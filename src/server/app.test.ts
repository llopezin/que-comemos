import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import { describe, expect, it } from "vitest";
import { createFakeAiClient } from "../../test/support/fake-ai-client";
import { createAiClientFactory } from "./ai-client-factory";
import { createApp } from "./app";
import { loadConfig } from "./config";
import type { AppDeps } from "./deps";
import { createLogger } from "./logger";

interface RecordedCall {
  url: string;
  contentType: string | null;
  body: Uint8Array;
}

function recordingFetch(respond: () => Response | Promise<Response>) {
  const calls: RecordedCall[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    calls.push({
      url: request.url,
      contentType: request.headers.get("content-type"),
      body: new Uint8Array(await request.arrayBuffer()),
    });
    return respond();
  };
  return { fetch, calls };
}

function testDeps(overrides: Partial<AppDeps> = {}): AppDeps {
  return {
    config: loadConfig({}),
    clock: { now: () => new Date("2026-01-01T00:00:00Z") },
    random: () => 0.5,
    tracerProvider: new TracerProvider({
      spanProcessors: [new SimpleSpanProcessor({ exporter: new InMemorySpanExporter() })],
    }),
    logger: createLogger({ destination: { write: () => {} } }),
    fetch: () => Promise.reject(new Error("unexpected fetch")),
    aiClientFactory: () => createFakeAiClient([]),
    ...overrides,
  };
}

const PROTOBUF = "application/x-protobuf";
const SPANS = new Uint8Array([0x0a, 0x02, 0x08, 0x01, 0xff]);

function postSpans() {
  return {
    method: "POST",
    headers: { "content-type": PROTOBUF },
    body: SPANS,
  };
}

describe("GET /api/health", () => {
  it("answers 200 ok with a keyless config", async () => {
    const app = createApp(testDeps());

    const res = await app.request("/api/health");

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });

  it("answers with the entry point's AI Client factory and no key", async () => {
    const config = loadConfig({});
    const app = createApp({
      ...testDeps(),
      config,
      aiClientFactory: createAiClientFactory(config, () => {
        throw new Error("the adapter must not be built");
      }),
    });

    const res = await app.request("/api/health");

    expect(res.status).toBe(200);
  });
});

describe("POST /otel/v1/traces", () => {
  it("forwards the body and content type to the configured collector", async () => {
    const upstream = recordingFetch(() => new Response(null, { status: 200 }));
    const app = createApp(
      testDeps({
        config: loadConfig({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector:4318/" }),
        fetch: upstream.fetch,
      }),
    );

    const res = await app.request("/otel/v1/traces", postSpans());

    expect(res.status).toBe(200);
    expect(upstream.calls).toEqual([
      { url: "http://collector:4318/v1/traces", contentType: PROTOBUF, body: SPANS },
    ]);
  });
});

describe("POST /otel/v1/traces without a collector", () => {
  it("answers 204 and never calls fetch", async () => {
    const upstream = recordingFetch(() => new Response(null, { status: 200 }));
    const app = createApp(testDeps({ fetch: upstream.fetch }));

    const res = await app.request("/otel/v1/traces", postSpans());

    expect(res.status).toBe(204);
    expect(upstream.calls).toEqual([]);
  });
});

describe("POST /otel/v1/traces when the collector fails", () => {
  const withCollector = (fetch: typeof globalThis.fetch) =>
    createApp(
      testDeps({
        config: loadConfig({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector:4318" }),
        fetch,
      }),
    );

  it("answers 502 when the collector is unreachable", async () => {
    const app = withCollector(() => Promise.reject(new TypeError("fetch failed")));

    const res = await app.request("/otel/v1/traces", postSpans());

    expect(res.status).toBe(502);
  });

  it("answers 502 when the collector rejects the spans", async () => {
    const upstream = recordingFetch(() => new Response("unavailable", { status: 503 }));
    const app = withCollector(upstream.fetch);

    const res = await app.request("/otel/v1/traces", postSpans());

    expect(res.status).toBe(502);
    expect(upstream.calls).toHaveLength(1);
  });
});

describe("request logging", () => {
  it("logs method, route and status without headers or bodies", async () => {
    const lines: string[] = [];
    const app = createApp(
      testDeps({
        logger: createLogger({ destination: { write: (l: string) => void lines.push(l) } }),
      }),
    );

    await app.request("/api/health", { headers: { authorization: "Bearer secret-bearer-token" } });

    const text = lines.join("");
    expect(text).not.toContain("secret-bearer-token");
    expect(JSON.parse(text)).toMatchObject({
      level: "info",
      msg: "request",
      method: "GET",
      route: "/api/health",
      status: 200,
    });
  });
});
