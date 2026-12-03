// The one module every server call goes through. It takes `fetch` so tests
// can route calls into the in-process server (see test/support/render-app).
import { SpanStatusCode, trace, type Tracer } from "@opentelemetry/api";
import { WEB_SERVICE_NAME } from "../shared/telemetry";

export type Fetch = typeof globalThis.fetch;

export type HealthStatus = "ok" | "unreachable";

export interface Api {
  /** GET /api/health. Never throws: a network error or a non-200 is "unreachable". */
  checkHealth(): Promise<HealthStatus>;
}

/** The browser's tracer. A no-op until `initTelemetry()` registers a provider. */
export const webTracer = (): Tracer => trace.getTracer(WEB_SERVICE_NAME);

/**
 * Each call reads `globalThis.fetch` at call time, so the fetch instrumentation
 * applies even if it is registered after the Api is built.
 */
const browserFetch: Fetch = (input, init) => globalThis.fetch(input, init);

export function createApi(fetch: Fetch = browserFetch, tracer: Tracer = webTracer()): Api {
  return {
    checkHealth() {
      // The fetch must start synchronously inside the span: StackContextManager
      // only carries context synchronously, and the fetch instrumentation reads
      // the active context to parent its span and build `traceparent`.
      return tracer.startActiveSpan("ui.health", async (span) => {
        let status: HealthStatus;
        try {
          const res = await fetch("/api/health");
          status = res.status === 200 ? "ok" : "unreachable";
        } catch {
          status = "unreachable";
        }
        if (status === "unreachable") span.setStatus({ code: SpanStatusCode.ERROR });
        span.end();
        return status;
      });
    },
  };
}
