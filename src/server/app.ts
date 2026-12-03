import { Hono } from "hono";
import { ADAPTATIONS_PATH } from "../shared/adaptations";
import { PROPOSALS_PATH } from "../shared/proposals";
import { OTEL_PROXY_PREFIX } from "../shared/telemetry";
import type { AppDeps } from "./deps";
import { otelProxy } from "./otel-proxy";
import { createDailyBudget } from "./daily-budget";
import { createTokenBucketLimiter, type RouteLimits } from "./limiter";
import { personCookie } from "./person-cookie";
import { requestTelemetry } from "./request-telemetry";
import { adaptationsRoute } from "./routes/adaptations";
import { proposalsRoute } from "./routes/proposals";

export function createApp(deps: AppDeps) {
  const app = new Hono();
  // One IP floor and one Usage Limit for every route that charges them, so
  // switching routes can't double either.
  const limits: RouteLimits = {
    ipFloor: createTokenBucketLimiter({ ...deps.config.ipFloor, clock: deps.clock }),
    usageLimit: createDailyBudget({ ...deps.config.usageLimit, clock: deps.clock }),
  };
  app.use(requestTelemetry(deps.logger, deps.clock));
  app.use("/api/*", personCookie());
  app.get("/api/health", (c) => c.json({ status: "ok" }));
  app.route(PROPOSALS_PATH, proposalsRoute(deps, limits));
  app.route(ADAPTATIONS_PATH, adaptationsRoute(deps, limits));
  app.route(
    OTEL_PROXY_PREFIX,
    otelProxy({ otlpEndpoint: deps.config.otlpEndpoint, fetch: deps.fetch, logger: deps.logger }),
  );
  return app;
}
