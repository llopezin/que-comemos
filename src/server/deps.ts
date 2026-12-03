import type { TracerProvider } from "@opentelemetry/api";
import type { AiClientFactory } from "./ai-client-factory";
import type { Config } from "./config";

/** What the app logs through. `createLogger()` (pino) satisfies it. */
export interface AppLogger {
  info(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
  error(obj: object, msg?: string): void;
}

export interface Clock {
  now(): Date;
}

/** Returns a float in [0, 1), like `Math.random`. */
export type Random = () => number;

export interface AppDeps {
  config: Config;
  clock: Clock;
  random: Random;
  /** Where app code gets its tracers, never from the global. Tests pass an in-memory one. */
  tracerProvider: TracerProvider;
  logger: AppLogger;
  /** Outbound HTTP for the OTLP proxy. Tests pass a fake. */
  fetch: typeof globalThis.fetch;
  /** Called only when a route needs the AI Client, never at startup. */
  aiClientFactory: AiClientFactory;
}
