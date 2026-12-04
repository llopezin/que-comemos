// The server tests' AppDeps: in-memory telemetry, a fixed clock and IP, and a
// fake AI Client with no scripts. (render-app.tsx keeps its own copy for the UI.)
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import { createAiClientFactory } from "../../src/server/ai-client-factory";
import type { ModelProvider } from "../../src/server/ai/config";
import { loadConfig, type Env } from "../../src/server/config";
import type { AppDeps } from "../../src/server/deps";
import { createLogger } from "../../src/server/logger";
import { createFakeAiClient } from "./fake-ai-client";
import { createTestMetrics } from "./metrics";

export const TEST_CLIENT_IP = "203.0.113.7";

/** A real logger whose JSON lines are kept in `lines`, parsed. */
export function captureLogs() {
  const lines: Record<string, unknown>[] = [];
  const logger = createLogger({
    destination: { write: (line: string) => lines.push(JSON.parse(line) as never) },
  });
  return { logger, lines };
}

/**
 * The entry point's AI Client router over `env`, with a fake client for each
 * provider. A provider listed in `unbuildable` throws if it is ever built.
 */
export function routerDeps(env: Env, unbuildable: readonly ModelProvider[] = []) {
  const config = loadConfig(env);
  const logs = captureLogs();
  const builder = (provider: ModelProvider) => () => {
    if (unbuildable.includes(provider)) throw new Error(`${provider} must not be built`);
    return createFakeAiClient([]);
  };
  const deps = testDeps({
    config,
    logger: logs.logger,
    aiClientFactory: createAiClientFactory(config, {
      anthropic: builder("anthropic"),
      groq: builder("groq"),
    }),
  });
  return { deps, logLines: logs.lines };
}

export function testDeps(overrides: Partial<AppDeps> = {}): AppDeps {
  return {
    config: loadConfig({}),
    clock: { now: () => new Date("2026-01-01T00:00:00Z") },
    random: () => 0.5,
    tracerProvider: new TracerProvider({
      spanProcessors: [new SimpleSpanProcessor({ exporter: new InMemorySpanExporter() })],
    }),
    meterProvider: createTestMetrics().meterProvider,
    clientIp: () => TEST_CLIENT_IP,
    logger: createLogger({ destination: { write: () => {} } }),
    fetch: () => Promise.reject(new Error("unexpected fetch")),
    aiClientFactory: () => createFakeAiClient([]),
    ...overrides,
  };
}
