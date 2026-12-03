import type { AiClient } from "./ai-client";
import type { Config } from "./config";

/** Returns the AI Client, building it on first use. Passed to `createApp`. */
export type AiClientFactory = () => AiClient;

/** Thrown the first time the AI Client is needed when no key is configured. */
export class MissingApiKeyError extends Error {
  override readonly name = "MissingApiKeyError";
  readonly kind = "missing_api_key";

  constructor() {
    super("ANTHROPIC_API_KEY is not set: the AI Client cannot be built. Add it to .env.");
  }
}

/**
 * The entry point's lazy AI Client factory. Nothing is built at startup, so
 * the server boots and answers health without a key; the first use without
 * one throws `MissingApiKeyError` instead of a confusing SDK failure.
 */
export function createAiClientFactory(
  config: Pick<Config, "anthropicApiKey">,
  build: (apiKey: string) => AiClient,
): AiClientFactory {
  let client: AiClient | undefined;
  return () => {
    if (client !== undefined) return client;
    if (config.anthropicApiKey === undefined) throw new MissingApiKeyError();
    client = build(config.anthropicApiKey);
    return client;
  };
}
