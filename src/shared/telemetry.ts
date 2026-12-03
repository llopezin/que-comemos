// Telemetry names shared by the browser, the server, the Vite dev proxy and
// scripts/trace-check. No imports, so plain `node` can load this file too.

/** `service.name` on the browser's spans. */
export const WEB_SERVICE_NAME = "quecomemos-web";

/** Same-origin prefix the browser exports its telemetry under; the server forwards it to the collector. */
export const OTEL_PROXY_PREFIX = "/otel";

/** The OTLP/HTTP traces path, below both the proxy prefix and the collector's base URL. */
export const OTLP_TRACES_PATH = "/v1/traces";

/** Where the browser posts its spans: `/otel/v1/traces`. */
export const BROWSER_TRACES_PATH = `${OTEL_PROXY_PREFIX}${OTLP_TRACES_PATH}`;
