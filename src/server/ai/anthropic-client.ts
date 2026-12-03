// The Anthropic AI Client adapter (ADR 0006). main.ts builds it through the
// lazy AI Client factory, and nothing else constructs it.
import type { MeterProvider, TracerProvider } from "@opentelemetry/api";
import type { AiClient } from "../ai-client";
import type { Config } from "../config";
import type { AppLogger, Clock, Random } from "../deps";

export interface AnthropicAiClientDeps {
  config: Config;
  clock: Clock;
  random: Random;
  tracerProvider: TracerProvider;
  meterProvider: MeterProvider;
  logger: AppLogger;
  /** The SDK's `fetch` option. Tests always pass a fake. */
  fetch?: typeof globalThis.fetch;
}

export function createAnthropicAiClient(_apiKey: string, _deps: AnthropicAiClientDeps): AiClient {
  // The SDK-backed adapter (maxRetries: 0, openTelemetry: false) lands in
  // "recipes prompt module and the Anthropic adapter, happy path".
  throw new Error("The Anthropic AI Client adapter is not built yet.");
}
