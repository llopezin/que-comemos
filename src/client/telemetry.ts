// Browser telemetry: the browser's spans join the server's trace. Each action
// a Person takes is a `ui.*` span (see ./api), the fetch instrumentation adds a
// child span and sends `traceparent`, and spans are exported to the same-origin
// `/otel/v1/traces`, which the server forwards to the collector.
import { context, propagation, trace } from "@opentelemetry/api";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { registerInstrumentations } from "@opentelemetry/instrumentation";
import { FetchInstrumentation } from "@opentelemetry/instrumentation-fetch";
import { resourceFromAttributes } from "@opentelemetry/resources";
import {
  BatchSpanProcessor,
  StackContextManager,
  TracerProvider,
  type SpanExporter,
} from "@opentelemetry/sdk-trace";
import { BROWSER_TRACES_PATH, OTEL_PROXY_PREFIX, WEB_SERVICE_NAME } from "../shared/telemetry";

export interface TelemetryOptions {
  /** Defaults to OTLP over HTTP to `{origin}/otel/v1/traces`. */
  exporter?: SpanExporter;
}

export interface Telemetry {
  /** Exports every span ended so far. */
  flush(): Promise<void>;
  /** Flushes, then unregisters everything `initTelemetry` registered. */
  shutdown(): Promise<void>;
}

/** Call once, before the first server call. `main.tsx` skips it in tests. */
export function initTelemetry(options: TelemetryOptions = {}): Telemetry {
  const exporter =
    options.exporter ?? new OTLPTraceExporter({ url: `${location.origin}${BROWSER_TRACES_PATH}` });
  const provider = new TracerProvider({
    resource: resourceFromAttributes({ "service.name": WEB_SERVICE_NAME }),
    spanProcessors: [new BatchSpanProcessor({ exporter })],
  });

  trace.setGlobalTracerProvider(provider);
  context.setGlobalContextManager(new StackContextManager().enable());
  // W3C trace context only: no `baggage` header leaves the browser.
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());

  // Same-origin requests carry `traceparent` by default, so no CORS list is needed.
  const unregister = registerInstrumentations({
    tracerProvider: provider,
    instrumentations: [
      // Deprecated in favour of the opentelemetry-browser repo's instrumentation.
      // Kept because the spec and research (#5) name it; moving is a later decision.
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      new FetchInstrumentation({
        // The exporter's own requests are not traced.
        ignoreUrls: [new RegExp(`${OTEL_PROXY_PREFIX}/v1/`)],
        ignoreNetworkEvents: true,
      }),
    ],
  });

  return {
    flush: () => provider.forceFlush(),
    async shutdown() {
      unregister();
      await provider.shutdown();
      trace.disable();
      context.disable();
      propagation.disable();
    },
  };
}
