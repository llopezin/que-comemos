// What the eval commands share: exit codes, the trace scope, the key check,
// `.env`, and the AI Client config an Eval Run uses.
import type { Config, Env } from "../src/server/config";
import type { RouteModels } from "./eval-command";

/** The command ran and passed. */
export const EXIT_OK = 0;
/** `pnpm eval`: the allergen gate failed on at least one run. */
export const EXIT_GATE_FAILED = 1;
/** `pnpm eval:calibrate`: the judge is not calibrated. */
export const EXIT_NOT_CALIBRATED = 1;
/** Nothing ran: bad flags, no key, or a malformed file. */
export const EXIT_USAGE = 2;

/** The eval traces' service name and tracer scope, apart from the app's. */
export const EVALS_SCOPE = "quecomemos-evals";

/** Whether `ANTHROPIC_API_KEY` is missing or blank. */
export function missingApiKey(env: Env): boolean {
  return (env.ANTHROPIC_API_KEY ?? "").trim() === "";
}

/**
 * The app's Config with the Eval Run's model per route, and content capture
 * off whatever the env says: eval spans carry ids only (ADR 0003).
 */
export function evalAiClientConfig(config: Config, models: RouteModels): Config {
  return {
    ...config,
    captureContent: false,
    ai: { ...config.ai, recipesModel: models.recipes, adaptationModel: models.chat },
  };
}
