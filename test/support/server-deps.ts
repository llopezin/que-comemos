// The server tests' AppDeps: in-memory telemetry, a fixed clock and IP, and a
// fake AI Client with no scripts. (render-app.tsx keeps its own copy for the UI.)
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import { loadConfig } from "../../src/server/config";
import type { AppDeps } from "../../src/server/deps";
import { createLogger } from "../../src/server/logger";
import { createFakeAiClient } from "./fake-ai-client";
import { createTestMetrics } from "./metrics";

export const TEST_CLIENT_IP = "203.0.113.7";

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
