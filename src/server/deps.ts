import type { MeterProvider, TracerProvider } from "@opentelemetry/api";
import type { Context } from "hono";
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
  /** Where app code gets its meters, never from the global. Tests pass an in-memory one. */
  meterProvider: MeterProvider;
  /** The client's IP address, for the IP floor. main.ts reads the connection; tests pass a constant. */
  clientIp: (c: Context) => string;
  logger: AppLogger;
  /** Outbound HTTP for the OTLP proxy. Tests pass a fake. */
  fetch: typeof globalThis.fetch;
  /** Called only when a route needs the AI Client, never at startup. */
  aiClientFactory: AiClientFactory;
}
