// `pnpm eval`: wires the real deps into the eval command. Runs with tsx,
// outside Vitest. Calls the real Claude API: it costs money and never runs in CI.
import { execFileSync } from "node:child_process";
import { metrics, trace } from "@opentelemetry/api";
import { pino } from "pino";
import { createAnthropicAiClient } from "../src/server/ai/anthropic-client";
import { loadConfig } from "../src/server/config";
import { createLogger } from "../src/server/logger";
import { run } from "./eval-command";
import { createAnthropicJudge } from "./judge/judge";

loadDotEnv();
const env = { ...process.env };
const config = loadConfig(env);
const clock = { now: () => new Date() };
// The adapter's log lines go to stderr: stdout is the Markdown summary.
const logger = createLogger({ destination: pino.destination({ dest: 2, sync: true }) });

process.exitCode = await run(process.argv.slice(2), {
  aiClientFor: (models) =>
    createAnthropicAiClient(config.anthropicApiKey ?? "", {
      config: {
        ...config,
        ai: { ...config.ai, recipesModel: models.recipes, adaptationModel: models.chat },
      },
      clock,
      random: Math.random,
      // No-ops until eval traces are wired: the evals don't export the app's metrics.
      tracerProvider: trace.getTracerProvider(),
      meterProvider: metrics.getMeterProvider(),
      logger,
    }),
  // Builds its SDK client on the first call, after the command has checked the key.
  judge: createAnthropicJudge(config.anthropicApiKey ?? "", {
    tracerProvider: trace.getTracerProvider(),
  }),
  rootDir: process.cwd(),
  clock,
  gitSha: execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim(),
  stdout: process.stdout,
  env,
});

/** Loads `.env` into `process.env` if it exists, as the server does. */
function loadDotEnv(): void {
  try {
    process.loadEnvFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}
