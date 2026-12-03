import { context } from "@opentelemetry/api";
import { getRPCMetadata, RPCType } from "@opentelemetry/core";
import type { MiddlewareHandler } from "hono";
import { routePath } from "hono/route";
import { OTEL_PROXY_PREFIX } from "../shared/telemetry";
import type { AppLogger, Clock } from "./deps";

/**
 * Names the HttpInstrumentation server span after the matched Hono route
 * (`GET /api/health`) and logs one line per request. It runs inside the server
 * span, so under the telemetry preload the line carries `trace_id` and `span_id`.
 * Only method, route, status and duration are logged: never headers or bodies.
 */
export function requestTelemetry(logger: AppLogger, clock: Clock): MiddlewareHandler {
  return async (c, next) => {
    const started = clock.now().getTime();
    await next();

    // After next(), the current route index points at the handler that answered.
    const route = routePath(c);
    const metadata = getRPCMetadata(context.active());
    if (metadata?.type === RPCType.HTTP && route !== "*" && route !== "/*") {
      metadata.route = route;
    }

    if (c.req.path.startsWith(`${OTEL_PROXY_PREFIX}/`)) return;
    logger.info(
      {
        method: c.req.method,
        route,
        status: c.res.status,
        durationMs: clock.now().getTime() - started,
      },
      "request",
    );
  };
}
