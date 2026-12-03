// The Adaptation use case (ADR 0006): one chat turn. It streams the reply's
// text live, decides what the turn ends in, and returns the raw output of
// every AI call for evals, as proposeRecipes does.
import type { Meter } from "@opentelemetry/api";
import type { AllergenId, AllergyProfile } from "../../shared/allergens";
import type { ChatWindow } from "../../shared/chat-window";
import type { ShownRecipeCard } from "../../shared/recipes";
import { AiClientError, type AiClient, type AiClientErrorKind } from "../ai-client";
import { createCallLog, type CallLog, type Logged } from "./validated-call";

export interface AdaptRecipeDeps {
  aiClient: AiClient;
  /** For the Adaptation counters. */
  meter: Meter;
}

export interface AdaptRecipeRequest {
  /** The card as shown, its `allergens` union already recomputed by the server. */
  card: ShownRecipeCard;
  allergyProfile: AllergyProfile;
  window: ChatWindow;
  /** The Person's message for this turn. */
  message: string;
}

/** What the use case emits live, before its outcome. Only the first AI call's events. */
export type AdaptationEvent = { type: "text"; delta: string } | { type: "card_pending" };

/** What the turn ends in. The route maps each to its closing SSE events. */
export type AdaptationOutcome =
  /** A validated, checked card with its full `allergens` union. */
  | { type: "card"; card: ShownRecipeCard }
  | { type: "not_applied"; reason: "allergen"; allergens: AllergenId[] }
  | { type: "not_applied"; reason: "invalid_output" }
  /** The reply was text only: the card doesn't change. */
  | { type: "text_only" }
  | { type: "error"; kind: "refusal" }
  /** The AI Client failed. `afterFirstEvent` says whether anything had been emitted. */
  | {
      type: "ai_client_error";
      kind: Exclude<AiClientErrorKind, "aborted">;
      afterFirstEvent: boolean;
    }
  /** The caller's signal aborted the call: the client is gone. */
  | { type: "aborted" };

export type Adaptation = Logged<AdaptationOutcome>;

export async function adaptRecipe(
  deps: AdaptRecipeDeps,
  request: AdaptRecipeRequest,
  signal: AbortSignal,
  onEvent: (event: AdaptationEvent) => void,
): Promise<Adaptation> {
  const calls = createCallLog<AdaptationOutcome>(signal);
  let emitted = false;
  const emit = (event: AdaptationEvent) => {
    emitted = true;
    onEvent(event);
  };
  try {
    return await adapt(deps.aiClient, calls, request, emit);
  } catch (error) {
    if (!(error instanceof AiClientError)) throw error;
    if (error.kind === "aborted") return calls.finish({ type: "aborted" });
    return calls.finish({ type: "ai_client_error", kind: error.kind, afterFirstEvent: emitted });
  }
}

async function adapt(
  aiClient: AiClient,
  calls: CallLog<AdaptationOutcome>,
  request: AdaptRecipeRequest,
  emit: (event: AdaptationEvent) => void,
): Promise<Adaptation> {
  const first = await calls.call(
    (options) =>
      aiClient.adaptRecipe(
        {
          card: request.card,
          allergyProfile: request.allergyProfile,
          window: request.window,
          request: request.message,
        },
        options,
      ),
    (event) => {
      if (event.type === "text") emit({ type: "text", delta: event.delta });
      if (event.type === "output_started") emit({ type: "card_pending" });
    },
  );

  const toolCall = first.outputStarted || first.hasOutput;
  // A refusal, or an end_turn with no text and no tool call, gets the refusal copy.
  if (first.stopReason === "refusal" || (!toolCall && first.text === "")) {
    return calls.finish({ type: "error", kind: "refusal" });
  }
  if (!toolCall) return calls.finish({ type: "text_only" });

  // The card path (validation, correction, Allergen Check) is built by
  // "A card Adaptation, end to end" (#47). Until then, a card is never applied.
  return calls.finish({ type: "not_applied", reason: "invalid_output" });
}
