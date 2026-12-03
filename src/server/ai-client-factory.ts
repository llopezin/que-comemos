import type { AiClient } from "./ai-client";
import { modelEntry, type ModelProvider } from "./ai/config";
import type { Config } from "./config";

/**
 * Returns the AI Client for a route whose model is `model`, building that
 * model's provider client on first use. Passed to `createApp`. Throws
 * `MissingApiKeyError` when that provider has no key.
 */
export type AiClientFactory = (model: string) => AiClient;

/** Builds one provider's real client from its API key. Only main.ts passes real ones. */
export type ProviderClientBuilders = Readonly<Record<ModelProvider, (apiKey: string) => AiClient>>;

/** The env variable holding each provider's key. */
export const API_KEY_VARIABLES = {
  anthropic: "ANTHROPIC_API_KEY",
  groq: "GROQ_API_KEY",
} as const satisfies Record<ModelProvider, string>;

export type ApiKeyVariable = (typeof API_KEY_VARIABLES)[ModelProvider];

/** Thrown the first time a provider's client is needed when its key is not configured. */
export class MissingApiKeyError extends Error {
  override readonly name = "MissingApiKeyError";
  readonly kind = "missing_api_key";
  /** The env variable to set. Safe to log: a name, never a value. */
  readonly variable: ApiKeyVariable;

  constructor(variable: ApiKeyVariable) {
    super(`${variable} is not set: the AI Client cannot be built. Add it to .env.`);
    this.variable = variable;
  }
}

type FactoryConfig = Pick<Config, "anthropicApiKey" | "groqApiKey"> & {
  ai: Pick<Config["ai"], "recipesModel" | "adaptationModel">;
};

/**
 * The entry point's lazy AI Client router. Nothing is built at startup, so
 * the server boots and answers health without either key. Each provider's
 * client is built at most once, on first use. The returned AI Client sends
 * `proposeRecipes` to the recipes model's provider and `adaptRecipe` to the
 * chat model's provider; the call that names a model builds its provider at
 * once, so a missing key throws there, before any stream.
 */
export function createAiClientFactory(
  config: FactoryConfig,
  builders: ProviderClientBuilders,
): AiClientFactory {
  const keys: Record<ModelProvider, string | undefined> = {
    anthropic: config.anthropicApiKey,
    groq: config.groqApiKey,
  };
  const clients = new Map<ModelProvider, AiClient>();

  function clientFor(model: string): AiClient {
    const provider = providerOf(model);
    const built = clients.get(provider);
    if (built !== undefined) return built;
    const apiKey = keys[provider];
    if (apiKey === undefined) throw new MissingApiKeyError(API_KEY_VARIABLES[provider]);
    const client = builders[provider](apiKey);
    clients.set(provider, client);
    return client;
  }

  const router: AiClient = {
    proposeRecipes: (input, options) =>
      clientFor(config.ai.recipesModel).proposeRecipes(input, options),
    adaptRecipe: (input, options) =>
      clientFor(config.ai.adaptationModel).adaptRecipe(input, options),
  };

  return (model) => {
    clientFor(model);
    return router;
  };
}

/** Config refuses an uncatalogued model at startup, so this only guards misuse. */
function providerOf(model: string): ModelProvider {
  const entry = modelEntry(model);
  if (entry === undefined) throw new Error(`"${model}" is not in MODEL_CATALOG`);
  return entry.provider;
}
