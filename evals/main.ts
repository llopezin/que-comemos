// `pnpm eval`: wires the real deps into the eval command. Runs with tsx,
// outside Vitest. Calls the real Claude API: it costs money and never runs in CI.
import { execFileSync } from "node:child_process";
import { context, metrics, trace, type TracerProvider } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BatchSpanProcessor, TracerProvider as SdkTracerProvider } from "@opentelemetry/sdk-trace";
import { pino } from "pino";
import { createAnthropicAiClient } from "../src/server/ai/anthropic-client";
import { loadConfig } from "../src/server/config";
import { createLogger } from "../src/server/logger";
import { run } from "./eval-command";
import { createAnthropicJudge } from "./judge/judge";

loadDotEnv();
const env = { ...process.env };
const config = loadConfig(env);
const telemetry = startTraces(config.otlpEndpoint);
const clock = { now: () => new Date() };
// The adapter's log lines go to stderr: stdout is the Markdown summary.
const logger = createLogger({ destination: pino.destination({ dest: 2, sync: true }) });

try {
  process.exitCode = await run(process.argv.slice(2), {
    aiClientFor: (models) =>
      createAnthropicAiClient(config.anthropicApiKey ?? "", {
        config: {
          ...config,
          ai: { ...config.ai, recipesModel: models.recipes, adaptationModel: models.chat },
        },
        clock,
        random: Math.random,
        // Content capture follows OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT through `config`.
        tracerProvider: telemetry.tracerProvider,
        // A no-op: the evals don't export the app's metrics.
        meterProvider: metrics.getMeterProvider(),
        logger,
      }),
    // Builds its SDK client on the first call, after the command has checked the key.
    judge: createAnthropicJudge(config.anthropicApiKey ?? "", {
      tracerProvider: telemetry.tracerProvider,
    }),
    rootDir: process.cwd(),
    clock,
    gitSha: execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim(),
    stdout: process.stdout,
    tracerProvider: telemetry.tracerProvider,
    env,
  });
} finally {
  // Flushes the buffered spans before exit, even if the run threw.
  await telemetry.shutdown();
}

/**
 * With an OTLP endpoint, an OTel SDK that exports traces to it, with an
 * async-hooks context manager so each case run's spans nest under its root.
 * Without one, the no-op provider: no spans, and no trace ids in the report.
 */
function startTraces(endpoint: string | undefined): {
  tracerProvider: TracerProvider;
  /** Flushes the buffered spans; call it before exit. */
  shutdown(): Promise<void>;
} {
  if (endpoint === undefined) {
    return { tracerProvider: trace.getTracerProvider(), shutdown: () => Promise.resolve() };
  }
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  const tracerProvider = new SdkTracerProvider({
    resource: resourceFromAttributes({
      // Not OTEL_SERVICE_NAME: `.env` may name the API, and eval traces must not mix with its traffic.
      "service.name": "quecomemos-evals",
    }),
    spanProcessors: [
      new BatchSpanProcessor({ exporter: new OTLPTraceExporter({ url: `${endpoint}/v1/traces` }) }),
    ],
  });
  return {
    tracerProvider,
    // An unreachable collector must not fail the Eval Run.
    shutdown: () => tracerProvider.shutdown().catch(() => undefined),
  };
}

/** Loads `.env` into `process.env` if it exists, as the server does. */
function loadDotEnv(): void {
  try {
    process.loadEnvFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}
