import { Hono } from "hono";
import type { AiClientFactory } from "./ai-client-factory";
import type { Config } from "./config";
import { otelProxy } from "./otel-proxy";
import { requestTelemetry } from "./request-telemetry";

/** What the app logs through. `createLogger()` (pino) satisfies it. */
export interface Logger {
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
  logger: Logger;
  /** Outbound HTTP for the OTLP proxy. Tests pass a fake. */
  fetch: typeof globalThis.fetch;
  /** Called only when a route needs the AI Client, never at startup. */
  aiClientFactory: AiClientFactory;
}

export function createApp(deps: AppDeps) {
  const app = new Hono();
  app.use(requestTelemetry(deps.logger, deps.clock));
  app.get("/api/health", (c) => c.json({ status: "ok" }));
  app.route(
    "/otel",
    otelProxy({ otlpEndpoint: deps.config.otlpEndpoint, fetch: deps.fetch, logger: deps.logger }),
  );
  return app;
}
