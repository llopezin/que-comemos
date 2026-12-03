// The real Anthropic adapter over canned responses, with in-memory telemetry
// and a clock the fake fetch moves. Shared by the adapter tests.
import type { DataPoint, ResourceMetrics } from "@opentelemetry/sdk-metrics";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import { vi } from "vitest";
import type { AiClientEvent, AiStream } from "../../src/server/ai-client";
import { createAnthropicAiClient } from "../../src/server/ai/anthropic-client";
import { loadConfig } from "../../src/server/config";
import { createLogger } from "../../src/server/logger";
import {
  createFakeAnthropicFetch,
  messageStreamBody,
  sseResponse,
  type CannedMessage,
  type CannedResponse,
} from "./anthropic-sse";
import { createTestMetrics } from "./metrics";

export function setUpAdapter(responses: CannedResponse[], env: Record<string, string> = {}) {
  const exporter = new InMemorySpanExporter();
  const tracerProvider = new TracerProvider({
    spanProcessors: [new SimpleSpanProcessor({ exporter })],
  });
  const metrics = createTestMetrics();
  const logLines: Record<string, unknown>[] = [];
  let now = Date.parse("2026-01-01T00:00:00Z");
  // Each response takes 2 s to arrive.
  const anthropic = createFakeAnthropicFetch(responses, { beforeRespond: () => (now += 2000) });

  const client = createAnthropicAiClient("sk-test", {
    config: loadConfig(env),
    clock: { now: () => new Date(now) },
    random: () => 0.5,
    tracerProvider,
    meterProvider: metrics.meterProvider,
    logger: createLogger({
      destination: { write: (line: string) => logLines.push(JSON.parse(line) as never) },
    }),
    fetch: anthropic.fetch,
  });

  return {
    client,
    logLines,
    requests: anthropic.requests,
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

export function cannedMessage(message: CannedMessage): CannedResponse {
  return () => sseResponse(messageStreamBody(message));
}

export async function collect(stream: AiStream): Promise<AiClientEvent[]> {
  const events: AiClientEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

export function signal(): AbortSignal {
  return new AbortController().signal;
}

export function points(metrics: ResourceMetrics, name: string): DataPoint<unknown>[] {
  return (
    metrics.scopeMetrics.flatMap((scope) => scope.metrics).find((m) => m.descriptor.name === name)
      ?.dataPoints ?? []
  );
}
