import { Hono } from "hono";
import type { AiClientFactory } from "./ai-client-factory";
import type { Config } from "./config";

export interface Clock {
  now(): Date;
}

/** Returns a float in [0, 1), like `Math.random`. */
export type Random = () => number;

/** Placeholder until the pino logger lands. */
export interface Logger {
  info(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
  error(obj: object, msg?: string): void;
}

export interface AppDeps {
  config: Config;
  clock: Clock;
  random: Random;
  logger: Logger;
  /** Called only when a route needs the AI Client, never at startup. */
  aiClientFactory: AiClientFactory;
}

export function createApp(_deps: AppDeps) {
  const app = new Hono();
  app.get("/api/health", (c) => c.json({ status: "ok" }));
  return app;
}
