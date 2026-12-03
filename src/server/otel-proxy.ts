import { Hono } from "hono";
import { OTLP_TRACES_PATH } from "../shared/telemetry";
import type { AppLogger } from "./deps";

export interface OtelProxyDeps {
  /** The collector's base URL; with none, browser spans are dropped. */
  otlpEndpoint: string | undefined;
  fetch: typeof globalThis.fetch;
  logger: AppLogger;
}

/**
 * Same-origin `/otel/v1/traces`: the browser exports its spans here and the
 * server forwards them to the collector, so the browser never needs its address.
 */
export function otelProxy({ otlpEndpoint, fetch, logger }: OtelProxyDeps) {
  const app = new Hono();

  app.post(OTLP_TRACES_PATH, async (c) => {
    if (otlpEndpoint === undefined) return c.body(null, 204);

    const url = `${otlpEndpoint}${OTLP_TRACES_PATH}`;
    const headers = new Headers();
    const contentType = c.req.header("content-type");
    if (contentType !== undefined) headers.set("content-type", contentType);

    let upstream: Response;
    try {
      upstream = await fetch(url, { method: "POST", headers, body: await c.req.arrayBuffer() });
    } catch (error) {
      logger.warn({ err: error }, "otel proxy: collector unreachable");
      return c.body(null, 502);
    }
    if (!upstream.ok) {
      await upstream.body?.cancel();
      logger.warn({ status: upstream.status }, "otel proxy: collector rejected the spans");
      return c.body(null, 502);
    }

    const response = new Response(upstream.body, { status: upstream.status });
    const upstreamType = upstream.headers.get("content-type");
    if (upstreamType !== null) response.headers.set("content-type", upstreamType);
    return response;
  });

  return app;
}
