// `pnpm eval:calibrate`: wires the real judges into the calibrate command. Runs
// with tsx, outside Vitest. Calls the real Claude or Groq API (except
// `--append`): it costs money and never runs in CI.
import { trace } from "@opentelemetry/api";
import { loadDotEnv } from "../src/server/env";
import { run } from "./calibrate-command";
import { createJudgeFor } from "./judge/judges";

loadDotEnv();
const env = { ...process.env };

process.exitCode = await run(process.argv.slice(2), {
  // Each judge builds its client on the first call, after the command has checked the key.
  judgeFor: createJudgeFor(
    { anthropicApiKey: env.ANTHROPIC_API_KEY, groqApiKey: env.GROQ_API_KEY },
    { tracerProvider: trace.getTracerProvider() },
  ),
  rootDir: process.cwd(),
  stdout: process.stdout,
  env,
});
