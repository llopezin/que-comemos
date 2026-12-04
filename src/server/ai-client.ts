// The AI Client contract (ADR 0006): the one part of the app that talks to
// the model provider (Claude or Groq). Use cases and the routes depend on
// this interface; the Anthropic and Groq adapters (ADR 0007), behind the
// router in ai-client-factory, and the scripted fake in test/support
// implement it.

import type { AllergyProfile, ProfileEntryId } from "../shared/allergens";
import type { ChatWindow } from "../shared/chat-window";
import type { IngredientList } from "../shared/ingredient-list";
import type { ShownRecipeCard } from "../shared/recipes";

export type { AllergyProfile, ChatWindow, IngredientList };

// --- Domain inputs -----------------------------------------------------------

/** The Recipe Card an Adaptation starts from: the card as shown. */
export type RecipeCard = ShownRecipeCard;

export interface ProposeRecipesInput {
  ingredientList: IngredientList;
  allergyProfile: AllergyProfile;
  /** The validation error from the previous call, for the correction retry. */
  correction?: string;
  /**
   * The Allergy Profile entries whose Allergen clashed, to avoid on the
   * regeneration after every card was discarded.
   */
  avoidAllergens?: readonly ProfileEntryId[];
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
  /**
   * The `update_recipe` tool call has started, before any of its JSON. Only
   * `adaptRecipe` emits it, at most once, after the text and before `output`.
   */
  | { type: "output_started" }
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

/** Two usages summed, field by field. */
export function addUsage(a: Usage, b: Usage): Usage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadInputTokens: a.cacheReadInputTokens + b.cacheReadInputTokens,
    cacheCreationInputTokens: a.cacheCreationInputTokens + b.cacheCreationInputTokens,
  };
}
