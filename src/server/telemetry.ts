// Second preload: starts the OpenTelemetry Node SDK before the app is imported.
// Loaded with `--import` by both `tsx watch` (dev) and `node` (production).
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { OTLPLogExporter } from "@opentelemetry/exporter-logs-otlp-proto";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-proto";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { HttpInstrumentation } from "@opentelemetry/instrumentation-http";
import { PinoInstrumentation } from "@opentelemetry/instrumentation-pino";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { BatchLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { BatchSpanProcessor } from "@opentelemetry/sdk-trace";
import { loadConfig } from "./config";
import { loadDotEnv } from "./env";

const DEV_METRIC_INTERVAL_MS = 5_000;
const PROD_METRIC_INTERVAL_MS = 60_000;
const SHUTDOWN_TIMEOUT_MS = 2_000;

// This preload runs before main.ts, so it loads .env itself.
loadDotEnv();
const config = loadConfig({ ...process.env, NODE_ENV: process.env.NODE_ENV });

// No collector configured: telemetry is dropped, so the SDK is not started.
if (config.otlpEndpoint !== undefined) {
  const base = config.otlpEndpoint.replace(/\/+$/, "");
  const metricInterval =
    config.environment === "production" ? PROD_METRIC_INTERVAL_MS : DEV_METRIC_INTERVAL_MS;

  const sdk = new NodeSDK({
    serviceName: process.env.OTEL_SERVICE_NAME ?? "quecomemos-api",
    textMapPropagator: new W3CTraceContextPropagator(),
    spanProcessors: [
      new BatchSpanProcessor({ exporter: new OTLPTraceExporter({ url: `${base}/v1/traces` }) }),
    ],
    metricReaders: [
      new PeriodicExportingMetricReader({
        exporter: new OTLPMetricExporter({ url: `${base}/v1/metrics` }),
        exportIntervalMillis: metricInterval,
        exportTimeoutMillis: metricInterval,
      }),
    ],
    logRecordProcessors: [
      new BatchLogRecordProcessor({ exporter: new OTLPLogExporter({ url: `${base}/v1/logs` }) }),
    ],
    instrumentations: [
      new HttpInstrumentation({
        // The browser's own span exports are not traced.
        ignoreIncomingRequestHook: (request) => request.url?.startsWith("/otel/") ?? false,
      }),
      new PinoInstrumentation(),
    ],
  });

  // Exporters fail in the background when the collector is unreachable; start() never throws for it.
  sdk.start();

  // Flush what is buffered, then let the signal end the process as it would have.
  const shutdown = (signal: NodeJS.Signals) => {
    const timeout = new Promise((resolve) => setTimeout(resolve, SHUTDOWN_TIMEOUT_MS).unref());
    void Promise.race([sdk.shutdown(), timeout])
      .catch(() => undefined)
      .finally(() => process.kill(process.pid, signal));
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}
