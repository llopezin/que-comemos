// The Adaptation use case (ADR 0006): one chat turn. It streams the reply's
// text live, decides what the turn ends in, and returns the raw output of
// every AI call for evals, as proposeRecipes does.
import type { Meter } from "@opentelemetry/api";
import { checkAllergens } from "../../shared/allergen-check";
import type { AllergenId, AllergyProfile } from "../../shared/allergens";
import type { ChatWindow } from "../../shared/chat-window";
import { modelRecipeCardSchema, type ShownRecipeCard } from "../../shared/recipes";
import {
  AiClientError,
  ZERO_USAGE,
  type AdaptRecipeInput,
  type AiClient,
  type AiClientErrorKind,
} from "../ai-client";
import {
  createCallLog,
  createUnrecognisedIngredientsCounter,
  validateWithCorrection,
  type CallLog,
  type Logged,
} from "./validated-call";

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
  /** A text-only reply cut off at `max_tokens`: incomplete, as a cut is. */
  | { type: "text_cut" }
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
    return await adapt(deps.aiClient, calls, createCounters(deps.meter), request, signal, emit);
  } catch (error) {
    if (!(error instanceof AiClientError)) throw error;
    if (error.kind === "aborted") return calls.finish({ type: "aborted" });
    return calls.finish({ type: "ai_client_error", kind: error.kind, afterFirstEvent: emitted });
  }
}

async function adapt(
  aiClient: AiClient,
  calls: CallLog<AdaptationOutcome>,
  counters: Counters,
  request: AdaptRecipeRequest,
  signal: AbortSignal,
  emit: (event: AdaptationEvent) => void,
): Promise<Adaptation> {
  const input: AdaptRecipeInput = {
    card: request.card,
    allergyProfile: request.allergyProfile,
    window: request.window,
    request: request.message,
  };
  const first = await calls.call(
    (options) => aiClient.adaptRecipe(input, options),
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
  if (!toolCall) {
    // The spec covers `max_tokens` only with a tool call. A text-only reply
    // cut off there is a half-sentence: it is shown incomplete, as a cut is,
    // and is left out of the next window.
    if (first.stopReason === "max_tokens") return calls.finish({ type: "text_cut" });
    return calls.finish({ type: "text_only" });
  }

  // The card path. An invalid card gets one correction call; its text and
  // output_started are dropped (no onEvent): the Person keeps the first reply.
  // `max_tokens` is never corrected.
  const validated = await validateWithCorrection(first, {
    schema: modelRecipeCardSchema,
    schemaFailures: counters.schemaFailures,
    correct: (correction) => {
      if (signal.aborted) {
        throw new AiClientError(
          "aborted",
          { attempts: 0, usage: ZERO_USAGE },
          { cause: signal.reason },
        );
      }
      return calls.call((options) => aiClient.adaptRecipe({ ...input, correction }, options));
    },
  });
  // A refusal on the correction call still leaves the first reply's text: the change isn't applied.
  if (!validated.ok) return notApplied({ type: "not_applied", reason: "invalid_output" });

  // The Allergen Check (ADR 0005): a conflict is refused, never regenerated.
  const check = checkAllergens(validated.output, request.allergyProfile);
  counters.unrecognisedIngredients.add(check.unrecognised);
  if (check.conflicts.length > 0) {
    counters.allergenRejections.add(1);
    return notApplied({ type: "not_applied", reason: "allergen", allergens: check.conflicts });
  }
  return calls.finish({ type: "card", card: { ...validated.output, allergens: check.allergens } });

  function notApplied(outcome: Extract<AdaptationOutcome, { type: "not_applied" }>) {
    counters.notApplied.add(1, { reason: outcome.reason });
    return calls.finish(outcome);
  }
}

type Counters = ReturnType<typeof createCounters>;

/** No attributes but `reason` on not_applied: nothing derived from the profile or the card (ADR 0003). */
function createCounters(meter: Meter) {
  return {
    schemaFailures: meter.createCounter("quecomemos.adaptation.schema_failures", {
      description: "Adapted Recipe Cards that failed validation",
    }),
    allergenRejections: meter.createCounter("quecomemos.adaptation.allergen_rejections", {
      description: "Adapted Recipe Cards the Allergen Check refused",
    }),
    notApplied: meter.createCounter("quecomemos.adaptation.not_applied", {
      description: "Adaptations not applied, by reason",
    }),
    unrecognisedIngredients: createUnrecognisedIngredientsCounter(meter),
  };
}
