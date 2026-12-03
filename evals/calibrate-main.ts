// `pnpm eval:calibrate`: wires the real judge into the calibrate command. Runs
// with tsx, outside Vitest. Calls the real Claude API (except `--append`): it
// costs money and never runs in CI.
import { trace } from "@opentelemetry/api";
import { run } from "./calibrate-command";
import { createAnthropicJudge } from "./judge/judge";

loadDotEnv();
const env = { ...process.env };

process.exitCode = await run(process.argv.slice(2), {
  // Builds its SDK client on the first call, after the command has checked the key.
  judge: createAnthropicJudge(env.ANTHROPIC_API_KEY ?? "", {
    tracerProvider: trace.getTracerProvider(),
  }),
  rootDir: process.cwd(),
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
