// What the eval commands share: exit codes, the trace scope, the key and
// catalog checks, and the AI Client an Eval Run uses.
import type { AiClient } from "../src/server/ai-client";
import {
  createAiClientFactory,
  MODEL_PROVIDERS,
  perProvider,
  PROVIDERS,
  type ApiKeyVariable,
} from "../src/server/ai-client-factory";
import { MODEL_CATALOG, modelEntry, type ModelProvider } from "../src/server/ai/config";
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

/**
 * The key variables, missing or blank in `env`, of the providers `models`
 * need, each once, in the catalog's provider order. The models must be
 * catalogued: check them with `uncataloguedModel` first.
 */
export function missingApiKeys(env: Env, models: readonly string[]): ApiKeyVariable[] {
  const providers = new Set(models.map((model) => modelEntry(model)?.provider));
  return MODEL_PROVIDERS.filter((provider) => providers.has(provider))
    .map((provider) => PROVIDERS[provider].keyVariable)
    .filter((variable) => (env[variable] ?? "").trim() === "");
}

/** The Spanish usage error naming the missing keys, for `command` (e.g. `pnpm eval`). */
export function missingApiKeysMessage(
  variables: readonly ApiKeyVariable[],
  command: string,
): string {
  const names = variables.join(" y ");
  const verb = variables.length > 1 ? "Faltan" : "Falta";
  return `${verb} ${names}. Las evaluaciones llaman a la API real de los modelos elegidos: añade ${variables.length > 1 ? "las claves" : "la clave"} a .env y vuelve a ejecutar \`${command}\`.`;
}

/**
 * A Spanish usage error when `model`, given by `flag`, is not in the model
 * catalog: an uncatalogued model has no price and no provider. `undefined`
 * when it is catalogued.
 */
export function uncataloguedModel(flag: string, model: string): string | undefined {
  if (modelEntry(model) !== undefined) return undefined;
  return `${flag} «${model}» no está en el catálogo de modelos. Modelos disponibles: ${Object.keys(MODEL_CATALOG).join(", ")}.`;
}

/** Builds one provider's real AI Client from its key and the Eval Run's config. */
export type EvalProviderBuilders = Readonly<
  Record<ModelProvider, (apiKey: string, config: Config) => AiClient>
>;

/**
 * Builds an Eval Run's AI Client per case run through the app's provider
 * router: each route goes to its model's provider, and each adapter gets
 * the Eval Run's config (`evalAiClientConfig`). Only `evals/main.ts` passes
 * the real builders.
 */
export function createEvalAiClientFor(
  config: Config,
  builders: EvalProviderBuilders,
): (models: RouteModels) => AiClient {
  return (models) => {
    const evalConfig = evalAiClientConfig(config, models);
    const withEvalConfig = perProvider(
      (provider) => (apiKey: string) => builders[provider](apiKey, evalConfig),
    );
    return createAiClientFactory(evalConfig, withEvalConfig)(models.recipes);
  };
}

/**
 * The longest `retry-after` an Eval Run waits out. The app gives up past its
 * own cap because a Person is waiting; an Eval Run has no Person and would
 * rather wait than record a rate limit as a failed run. Groq's free tier asks
 * for ~25 s once its per-minute token quota is spent.
 */
export const EVAL_RETRY_AFTER_CAP_MS = 120_000;

/**
 * The app's Config with the Eval Run's model per route, content capture off
 * whatever the env says (eval spans carry ids only, ADR 0003), and a longer
 * `retry-after` cap. Everything else in the retry policy stays the app's.
 */
export function evalAiClientConfig(config: Config, models: RouteModels): Config {
  return {
    ...config,
    captureContent: false,
    ai: {
      ...config.ai,
      recipesModel: models.recipes,
      adaptationModel: models.chat,
      retry: { ...config.ai.retry, retryAfterCapMs: EVAL_RETRY_AFTER_CAP_MS },
    },
  };
}
