// Checks that a browser-side span and the server's span land in one trace in
// otel-lgtm. Needs Docker and the built app; not part of `pnpm test`, which
// stays offline. Run it with `pnpm trace:check`.
//
// 1. Starts otel-lgtm (`docker compose up -d`).
// 2. Starts the built server with the OpenTelemetry preloads, as `pnpm start` does.
// 3. Plays the browser: posts a `ui.health` span and its fetch span as OTLP/JSON
//    to the same-origin `/otel/v1/traces`, then calls `/api/health` with a
//    `traceparent` naming that fetch span.
// 4. Asks Tempo, through Grafana, until the trace holds `ui.health` and a server
//    span whose parent is the fetch span, or gives up after the timeout.
//
// Env: TRACE_CHECK_PORT (a free port), GRAFANA_URL (http://localhost:3000),
// OTLP_ENDPOINT (http://localhost:4318), TRACE_CHECK_TIMEOUT_MS (90000),
// TRACE_CHECK_SKIP_COMPOSE=1 when otel-lgtm is already up.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { BROWSER_TRACES_PATH, WEB_SERVICE_NAME } from "../src/shared/telemetry.ts";

const grafana = process.env.GRAFANA_URL ?? "http://localhost:3000";
const otlpEndpoint = process.env.OTLP_ENDPOINT ?? "http://localhost:4318";
const timeoutMs = Number(process.env.TRACE_CHECK_TIMEOUT_MS ?? "90000");

const traceId = randomBytes(16).toString("hex");
const uiSpanId = randomBytes(8).toString("hex");
const fetchSpanId = randomBytes(8).toString("hex");

function log(message: string): void {
  console.log(`[trace-check] ${message}`);
}

/** Retries `attempt` until it returns a value, or throws once the deadline passes. */
async function poll<T>(what: string, attempt: () => Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await attempt();
      if (value !== undefined) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(2_000);
  }
  throw new Error(`Timed out waiting for ${what}`, { cause: lastError });
}

/** OTLP/JSON for what the browser sends: `ui.health` with the fetch span under it. */
function browserSpans(): unknown {
  const nowNs = BigInt(Date.now()) * 1_000_000n;
  const span = (spanId: string, parentSpanId: string, name: string, kind: number) => ({
    traceId,
    spanId,
    parentSpanId,
    name,
    kind,
    startTimeUnixNano: String(nowNs),
    endTimeUnixNano: String(nowNs + 5_000_000n),
  });
  return {
    resourceSpans: [
      {
        resource: {
          attributes: [{ key: "service.name", value: { stringValue: WEB_SERVICE_NAME } }],
        },
        scopeSpans: [
          {
            scope: { name: "trace-check" },
            spans: [
              span(uiSpanId, "", "ui.health", 1), // INTERNAL
              span(fetchSpanId, uiSpanId, "HTTP GET", 3), // CLIENT
            ],
          },
        ],
      },
    ],
  };
}

interface FoundSpan {
  name: string;
  spanId: string;
  parentSpanId: string;
}

/** Tempo may encode ids as hex or base64; compare them as hex. */
function toHex(id: unknown): string {
  if (typeof id !== "string" || id === "") return "";
  if (/^[0-9a-f]+$/i.test(id) && (id.length === 16 || id.length === 32)) return id.toLowerCase();
  return Buffer.from(id, "base64").toString("hex");
}

/** Every span object in Tempo's answer, whatever its exact JSON shape. */
function collectSpans(node: unknown, found: FoundSpan[] = []): FoundSpan[] {
  if (Array.isArray(node)) {
    for (const item of node) collectSpans(item, found);
  } else if (typeof node === "object" && node !== null) {
    const record = node as Record<string, unknown>;
    if (typeof record.name === "string" && "spanId" in record) {
      found.push({
        name: record.name,
        spanId: toHex(record.spanId),
        parentSpanId: toHex(record.parentSpanId),
      });
    }
    for (const value of Object.values(record)) collectSpans(value, found);
  }
  return found;
}

/** A port nothing listens on, so the check never talks to another server. */
async function freePort(): Promise<string> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => {
        if (typeof address === "object" && address !== null) resolve(String(address.port));
        else reject(new Error("could not pick a free port"));
      });
    });
  });
}

async function tempoDatasourceUid(): Promise<string | undefined> {
  const res = await fetch(`${grafana}/api/datasources`);
  if (!res.ok) return undefined;
  const sources = (await res.json()) as { type: string; uid: string }[];
  return sources.find((source) => source.type === "tempo")?.uid;
}

async function main(): Promise<void> {
  if (process.env.TRACE_CHECK_SKIP_COMPOSE !== "1") {
    log("starting otel-lgtm");
    const compose = spawnSync("docker", ["compose", "up", "-d"], { stdio: "inherit" });
    if (compose.status !== 0) throw new Error("docker compose up -d failed");
  }
  const tempoUid = await poll("Grafana's Tempo datasource", tempoDatasourceUid);

  const port = process.env.TRACE_CHECK_PORT ?? (await freePort());
  const app = `http://127.0.0.1:${port}`;
  log(`starting the server on :${port}`);
  const server = spawn(
    process.execPath,
    [
      "--import",
      "./dist/server/otel-register.js",
      "--import",
      "./dist/server/telemetry.js",
      "dist/server/main.js",
    ],
    {
      env: { ...process.env, PORT: port, OTEL_EXPORTER_OTLP_ENDPOINT: otlpEndpoint },
      stdio: ["ignore", "inherit", "inherit"],
    },
  );

  const exited = new Promise<never>((_, reject) => {
    server.once("exit", (code) => {
      reject(new Error(`the server exited early (code ${String(code)})`));
    });
  });
  exited.catch(() => undefined); // only awaited while waiting for the server

  try {
    await Promise.race([
      poll("the server", async () => ((await fetch(`${app}/api/health`)).ok ? true : undefined)),
      exited,
    ]);

    log(`trace ${traceId}: posting the browser spans to ${BROWSER_TRACES_PATH}`);
    const exported = await fetch(`${app}${BROWSER_TRACES_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(browserSpans()),
    });
    if (!exported.ok) throw new Error(`${BROWSER_TRACES_PATH} answered ${String(exported.status)}`);

    const health = await fetch(`${app}/api/health`, {
      headers: { traceparent: `00-${traceId}-${fetchSpanId}-01` },
    });
    if (!health.ok) throw new Error(`/api/health answered ${String(health.status)}`);

    log("asking Tempo for the trace");
    const spans = await poll("one trace with the browser and server spans", async () => {
      const res = await fetch(
        `${grafana}/api/datasources/proxy/uid/${tempoUid}/api/traces/${traceId}`,
      );
      if (!res.ok) return undefined;
      const found = collectSpans(await res.json());
      const browser = found.some((span) => span.spanId === uiSpanId && span.name === "ui.health");
      const serverSpan = found.find((span) => span.parentSpanId === fetchSpanId);
      return browser && serverSpan !== undefined ? found : undefined;
    });

    log(`PASS: trace ${traceId} holds ${spans.map((span) => span.name).join(", ")}`);
    log(`Open it in Grafana: ${grafana}/explore (Tempo, TraceQL: ${traceId})`);
  } finally {
    server.kill("SIGTERM");
  }
}

main().catch((error: unknown) => {
  console.error("[trace-check] FAIL:", error);
  process.exitCode = 1;
});
