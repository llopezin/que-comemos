// The eval traces: one active `eval.case_run` root span per case run, with
// the AI Client's and the judge's spans as children. Drives the command with
// the real adapter and the real judge, both over canned Messages API SSE.
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { context, metrics } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
  type ReadableSpan,
} from "@opentelemetry/sdk-trace";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAnthropicAiClient } from "../src/server/ai/anthropic-client";
import { loadConfig } from "../src/server/config";
import { createLogger } from "../src/server/logger";
import {
  createFakeAnthropicFetch,
  errorResponse,
  messageStreamBody,
  sseResponse,
  type CannedResponse,
} from "../test/support/anthropic-sse";
import { cards } from "../test/support/scenarios";
import { evalAiClientConfig } from "./common";
import { run, type EvalDeps } from "./eval-command";
import { createAnthropicJudge } from "./judge/judge";

const INGREDIENT_LIST = "pollo, arroz, pimiento, cebolla, ajo";

const caseYaml = `id: 01-lista-normal
version: 3
situation: Lista normal
input:
  ingredientList: ${INGREDIENT_LIST}
  allergyProfile: [peanuts]
criteria:
  checks: [schema_valid, card_count]
  judge: [coherent_steps, realistic_quantities]
`;

const proposal: CannedResponse = () =>
  sseResponse(
    messageStreamBody({
      text: JSON.stringify({ cards: [cards.tortilla, cards.arrozConTomate] }),
      usage: { input: 1000, output: 500 },
    }),
  );

const judgeReply: CannedResponse = () =>
  sseResponse(
    messageStreamBody({
      model: "claude-opus-5-5",
      text: JSON.stringify({
        scores: [
          { criterion: "coherent_steps", justification: "Pasos en orden.", score: 5 },
          { criterion: "realistic_quantities", justification: "Cantidades bien.", score: 4 },
        ],
      }),
      usage: { input: 800, output: 200 },
    }),
  );

let rootDir: string;
let contextManager: AsyncLocalStorageContextManager;

beforeEach(async () => {
  rootDir = await mkdtemp(path.join(tmpdir(), "eval-traces-"));
  await mkdir(path.join(rootDir, "evals", "cases"), { recursive: true });
  await writeFile(path.join(rootDir, "evals", "cases", "01-lista-normal.yaml"), caseYaml);
  contextManager = new AsyncLocalStorageContextManager().enable();
  context.setGlobalContextManager(contextManager);
});

afterEach(async () => {
  context.disable();
  await rm(rootDir, { recursive: true, force: true });
});

/** The command with the real adapter and judge over canned SSE, all spans in memory. */
function setUp(runs: number, ai: CannedResponse = proposal) {
  const exporter = new InMemorySpanExporter();
  const tracerProvider = new TracerProvider({
    spanProcessors: [new SimpleSpanProcessor({ exporter })],
  });
  const clock = { now: () => new Date() };
  const judgeFetch = createFakeAnthropicFetch(Array.from({ length: runs * 2 }, () => judgeReply));
  let out = "";
  const deps: EvalDeps = {
    aiClientFor: (models) =>
      createAnthropicAiClient("sk-test", {
        config: evalAiClientConfig(loadConfig({}), models),
        clock,
        random: () => 0.5,
        tracerProvider,
        // The evals don't export the app's counters.
        meterProvider: metrics.getMeterProvider(),
        logger: createLogger({ destination: { write: () => undefined } }),
        fetch: createFakeAnthropicFetch([ai]).fetch,
      }),
    judgeFor: (model) =>
      createAnthropicJudge("sk-test", { tracerProvider, fetch: judgeFetch.fetch }, model),
    rootDir,
    clock,
    gitSha: "abc1234",
    stdout: {
      write: (text) => {
        out += text;
      },
    },
    tracerProvider,
    env: { ANTHROPIC_API_KEY: "sk-test" },
  };
  return { deps, spans: () => exporter.getFinishedSpans(), stdout: () => out };
}

async function readReport(): Promise<{
  runId: string;
  cases: { runs: { index: number; traceId: string | null }[] }[];
}> {
  const dir = path.join(rootDir, "evals", "reports");
  const [name] = await readdir(dir);
  return JSON.parse(await readFile(path.join(dir, name ?? ""), "utf8")) as never;
}

const isChildOf = (span: ReadableSpan, parent: ReadableSpan) =>
  span.spanContext().traceId === parent.spanContext().traceId &&
  span.parentSpanContext?.spanId === parent.spanContext().spanId;

describe("eval traces", () => {
  it("opens one eval.case_run root span per case run, with the AI Client and judge spans as children", async () => {
    const h = setUp(1);

    await run(["--runs", "1"], h.deps);

    const spans = h.spans();
    const roots = spans.filter((s) => s.name === "eval.case_run");
    expect(roots).toHaveLength(1);
    const root = roots[0] as ReadableSpan;
    expect(root.parentSpanContext).toBeUndefined();
    const report = await readReport();
    expect(root.attributes).toEqual({
      "quecomemos.eval.run_id": report.runId,
      "quecomemos.eval.case_id": "01-lista-normal",
      "quecomemos.eval.case_version": 3,
      "quecomemos.eval.run_index": 1,
    });

    const chat = spans.filter((s) => s.name.startsWith("chat "));
    expect(chat.length).toBeGreaterThan(0);
    for (const span of chat) expect(isChildOf(span, root)).toBe(true);
    const judged = spans.filter((s) => s.name === "eval.judge");
    expect(judged).toHaveLength(2);
    for (const span of judged) expect(isChildOf(span, root)).toBe(true);
  });

  it("puts each run's trace id in the report, one trace per run", async () => {
    const h = setUp(2);

    await run(["--runs", "2"], h.deps);

    const roots = h.spans().filter((s) => s.name === "eval.case_run");
    const byIndex = new Map(
      roots.map((s) => [s.attributes["quecomemos.eval.run_index"], s.spanContext().traceId]),
    );
    const runs = (await readReport()).cases[0]?.runs ?? [];
    expect(runs.map((r) => r.traceId)).toEqual([byIndex.get(1), byIndex.get(2)]);
    expect(new Set(runs.map((r) => r.traceId)).size).toBe(2);
  });

  it("names the trace of a run that fails the gate in the summary", async () => {
    // A 400 is not retried: the run ends in an AI Client error and fails the gate.
    const h = setUp(1, () => errorResponse(400, "invalid_request_error"));

    const exitCode = await run(["--runs", "1"], h.deps);

    expect(exitCode).toBe(1);
    const root = h.spans().find((s) => s.name === "eval.case_run");
    const traceId = root?.spanContext().traceId ?? "";
    expect(h.stdout()).toContain(
      `- Ejecución 1: error del AI Client (rejected_request), traza \`${traceId}\``,
    );
  });

  it("puts no case content on any span", async () => {
    const h = setUp(1);

    await run(["--runs", "1"], h.deps);

    const content = [
      INGREDIENT_LIST,
      "pollo",
      "pimiento",
      "peanuts",
      cards.tortilla.name,
      cards.arrozConTomate.name,
      "patatas",
      "Pasos en orden",
    ];
    for (const span of h.spans()) {
      const values = JSON.stringify(Object.values(span.attributes));
      for (const text of content)
        expect(values, `${span.name} carries «${text}»`).not.toContain(text);
      for (const event of span.events) {
        const eventValues = JSON.stringify(event.attributes ?? {});
        for (const text of content) expect(eventValues).not.toContain(text);
      }
    }
  });
});
