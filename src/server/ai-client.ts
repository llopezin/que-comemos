// The AI Client contract (ADR 0006): the one part of the app that talks to
// Claude. Use cases and the routes depend on this interface; the Anthropic
// adapter (Build spec: Recipe proposals) and the scripted fake in
// test/support implement it.

// --- Placeholder domain inputs -------------------------------------------
// PLACEHOLDER: the specs that introduce the Zod schemas for the Ingredient
// List, the Allergy Profile, the Recipe Card and the Adaptation Chat window
// replace these types with the inferred ones.

/** PLACEHOLDER: the free-text Ingredient List as typed. */
export type IngredientList = string;
/** PLACEHOLDER: the ticked entries (Allergens plus lactose intolerance). */
export type AllergyProfile = readonly string[];
/** PLACEHOLDER: a Recipe Card, until its Zod schema exists. */
export type RecipeCard = unknown;
/** PLACEHOLDER: the Adaptation Chat messages sent with a turn. */
export type ChatWindow = readonly unknown[];

export interface ProposeRecipesInput {
  ingredientList: IngredientList;
  allergyProfile: AllergyProfile;
  /** The validation error from the previous call, for the correction retry. */
  correction?: string;
  /** Allergens to avoid on the regeneration after every card was discarded. */
  avoidAllergens?: AllergyProfile;
}

export interface AdaptRecipeInput {
  card: RecipeCard;
  allergyProfile: AllergyProfile;
  window: ChatWindow;
  request: string;
  /** The validation error from the previous call, for the correction retry. */
  correction?: string;
}

export interface AiCallOptions {
  signal: AbortSignal;
}

// --- Stream events ---------------------------------------------------------

/** Mirrors the Messages API `stop_reason`. */
export type StopReason =
  "end_turn" | "max_tokens" | "stop_sequence" | "tool_use" | "pause_turn" | "refusal";

/** Tokens summed over every attempt of one call. */
export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
}

export type AiClientEvent =
  /** A streamed text delta. */
  | { type: "text"; delta: string }
  /** The structured output or `update_recipe` input, unvalidated. */
  | { type: "output"; value: unknown }
  /** The last event of a successful call. */
  | { type: "done"; stopReason: StopReason; usage: Usage };

export type AiStream = AsyncIterable<AiClientEvent>;

export interface AiClient {
  proposeRecipes(input: ProposeRecipesInput, options: AiCallOptions): AiStream;
  adaptRecipe(input: AdaptRecipeInput, options: AiCallOptions): AiStream;
}

// --- Errors ----------------------------------------------------------------

export const AI_CLIENT_ERROR_KINDS = [
  "rate_limited",
  "overloaded",
  "server_error",
  "timeout",
  "stalled",
  "stream_interrupted",
  "rejected_request",
  "aborted",
] as const;

export type AiClientErrorKind = (typeof AI_CLIENT_ERROR_KINDS)[number];

/** Every failure of an AI Client call, aborts included, with the usage so far. */
export class AiClientError extends Error {
  override readonly name = "AiClientError";
  readonly kind: AiClientErrorKind;
  readonly attempts: number;
  readonly usage: Usage;

  constructor(
    kind: AiClientErrorKind,
    details: { attempts: number; usage: Usage },
    options?: ErrorOptions,
  ) {
    super(`AI Client call failed: ${kind} after ${String(details.attempts)} attempt(s)`, options);
    this.kind = kind;
    this.attempts = details.attempts;
    this.usage = details.usage;
  }
}

export const ZERO_USAGE: Usage = Object.freeze({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
});
