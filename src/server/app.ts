import { Hono } from "hono";
import type { AppDeps } from "./deps";
import { otelProxy } from "./otel-proxy";
import { requestTelemetry } from "./request-telemetry";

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
