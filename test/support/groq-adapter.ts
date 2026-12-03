// The real Groq adapter over canned responses, with in-memory telemetry and a
// clock the fake fetch moves. Shared by the Groq adapter tests.
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import { vi } from "vitest";
import { createGroqAiClient } from "../../src/server/ai/groq-client";
import { loadConfig, type Config } from "../../src/server/config";
import { captureLogs } from "./server-deps";
import { createFakeGroqFetch, type CannedResponse } from "./groq-sse";
import { createTestMetrics } from "./metrics";

export { collect, points, signal } from "./anthropic-adapter";

/** Both routes on Groq unless `env` says otherwise. */
export const GROQ_ENV = {
  RECIPES_MODEL: "openai/gpt-oss-120b",
  ADAPTATION_MODEL: "openai/gpt-oss-120b",
};

export function setUpGroqAdapter(
  responses: CannedResponse[],
  env: Record<string, string> = {},
  editConfig: (config: Config) => Config = (config) => config,
) {
  const exporter = new InMemorySpanExporter();
  const tracerProvider = new TracerProvider({
    spanProcessors: [new SimpleSpanProcessor({ exporter })],
  });
  const metrics = createTestMetrics();
  const logs = captureLogs();
  let now = Date.parse("2026-01-01T00:00:00Z");
  // Each response takes 2 s to arrive.
  const groq = createFakeGroqFetch(responses, { beforeRespond: () => (now += 2000) });

  const client = createGroqAiClient("gsk-test", {
    config: editConfig(loadConfig({ ...GROQ_ENV, ...env })),
    clock: { now: () => new Date(now) },
    random: () => 0.5,
    tracerProvider,
    meterProvider: metrics.meterProvider,
    logger: logs.logger,
    fetch: groq.fetch,
  });

  return {
    client,
    logLines: logs.lines,
    requests: groq.requests,
    collectMetrics: () => metrics.collect(),
    spans: async () => {
      // forceFlush waits on timers: under fake ones, run them.
      const flushed = tracerProvider.forceFlush();
      if (vi.isFakeTimers()) await vi.runAllTimersAsync();
      await flushed;
      return exporter.getFinishedSpans();
    },
  };
}
