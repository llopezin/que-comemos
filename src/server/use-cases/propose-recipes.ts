// The proposals use case (ADR 0006): calls the AI Client, validates its
// output and decides what is shown. Evals call it in-process, so it returns
// the raw output of every AI call alongside the outcome.
import type { Meter } from "@opentelemetry/api";
import { checkAllergens } from "../../shared/allergen-check";
import { ALLERGEN_IDS, type AllergenId, type AllergyProfile } from "../../shared/allergens";
import type { IngredientList } from "../../shared/ingredient-list";
import type { ProposalsErrorKind } from "../../shared/proposals";
import {
  modelOutputSchema,
  type ModelRecipeCard,
  type ShownRecipeCard,
} from "../../shared/recipes";
import {
  AiClientError,
  ZERO_USAGE,
  type AiClient,
  type ProposeRecipesInput,
  type StopReason,
  type Usage,
} from "../ai-client";

export interface ProposeRecipesDeps {
  aiClient: AiClient;
  /** For the schema-failure, allergen-rejection and unrecognised-ingredient counters. */
  meter: Meter;
}

export interface ProposeRecipesRequest {
  ingredientList: IngredientList;
  allergyProfile: AllergyProfile;
}

/** What the Person is shown. The route maps each to one terminal SSE event. */
export type ProposalOutcome =
  | { type: "result"; cards: ShownRecipeCard[]; discarded: number }
  | { type: "no_safe_recipes" }
  | { type: "error"; kind: ProposalsErrorKind }
  /** The caller's signal aborted the call: the client is gone, so nothing is shown. */
  | { type: "aborted" };

export interface Proposal {
  outcome: ProposalOutcome;
  /** The output of every AI call, before validation and the Allergen Check, in call order. */
  rawOutputs: unknown[];
  /** Usage summed over every AI call. */
  usage: Usage;
}

export async function proposeRecipes(
  deps: ProposeRecipesDeps,
  request: ProposeRecipesRequest,
  signal: AbortSignal,
): Promise<Proposal> {
  const calls = createCallLog(deps.aiClient, signal);
  const counters = createCounters(deps.meter);
  try {
    return await propose(calls, counters, request);
  } catch (error) {
    if (error instanceof AiClientError && error.kind === "aborted") {
      return calls.finish({ type: "aborted" });
    }
    throw error;
  }
}

async function propose(
  calls: CallLog,
  counters: Counters,
  request: ProposeRecipesRequest,
): Promise<Proposal> {
  const base: ProposeRecipesInput = {
    ingredientList: request.ingredientList,
    allergyProfile: request.allergyProfile,
  };

  const first = await proposeChecked(base);
  if (first === "invalid") return calls.finish({ type: "error", kind: "invalid_output" });
  if (first.cards.length > 0) return calls.finish(shown(first));

  // Every card was discarded: one regeneration that avoids what clashed.
  const second = await proposeChecked({ ...base, avoidAllergens: first.conflicts });
  if (second === "invalid") return calls.finish({ type: "error", kind: "invalid_output" });
  if (second.cards.length > 0) return calls.finish(shown(second));
  return calls.finish({ type: "no_safe_recipes" });

  /** One AI call, validated, then each card run through the Allergen Check. */
  async function proposeChecked(input: ProposeRecipesInput): Promise<CheckedSet | "invalid"> {
    const { output } = await calls.call(input);
    const parsed = modelOutputSchema.safeParse(output);
    if (!parsed.success) return "invalid";
    const checked = checkSet(parsed.data.cards, request.allergyProfile);
    counters.allergenRejections.add(checked.discarded);
    counters.unrecognisedIngredients.add(checked.unrecognised);
    return checked;
  }
}

function shown(set: CheckedSet): ProposalOutcome {
  return { type: "result", cards: set.cards, discarded: set.discarded };
}

/** One call's cards after the Allergen Check. */
interface CheckedSet {
  /** The safe cards, as shown: each with its full `allergens` union. */
  cards: ShownRecipeCard[];
  discarded: number;
  /** The union of every discarded card's conflicts, in `ALLERGEN_IDS` order. */
  conflicts: AllergenId[];
  unrecognised: number;
}

function checkSet(cards: readonly ModelRecipeCard[], profile: AllergyProfile): CheckedSet {
  const safe: ShownRecipeCard[] = [];
  const conflicts = new Set<AllergenId>();
  let unrecognised = 0;
  for (const card of cards) {
    const check = checkAllergens(card, profile);
    unrecognised += check.unrecognised;
    if (check.conflicts.length === 0) safe.push({ ...card, allergens: check.allergens });
    for (const id of check.conflicts) conflicts.add(id);
  }
  return {
    cards: safe,
    discarded: cards.length - safe.length,
    conflicts: ALLERGEN_IDS.filter((id) => conflicts.has(id)),
    unrecognised,
  };
}

type Counters = ReturnType<typeof createCounters>;

/** No attributes on either: nothing derived from the Allergy Profile or the list (ADR 0003). */
function createCounters(meter: Meter) {
  return {
    allergenRejections: meter.createCounter("quecomemos.recipe.allergen_rejections", {
      description: "Proposed Recipe Cards the Allergen Check discarded",
    }),
    unrecognisedIngredients: meter.createCounter("quecomemos.recipe.unrecognised_ingredients", {
      description: "Ingredient lines the allergen dictionary did not recognise",
    }),
  };
}

interface CallResult {
  output: unknown;
  stopReason: StopReason;
}

type CallLog = ReturnType<typeof createCallLog>;

/** Makes AI calls with the caller's signal, keeping every raw output and the summed usage. */
function createCallLog(aiClient: AiClient, signal: AbortSignal) {
  const rawOutputs: unknown[] = [];
  let usage: Usage = ZERO_USAGE;

  return {
    async call(input: ProposeRecipesInput): Promise<CallResult> {
      let output: unknown = null;
      let stopReason: StopReason = "end_turn";
      try {
        for await (const event of aiClient.proposeRecipes(input, { signal })) {
          if (event.type === "output") output = event.value;
          if (event.type === "done") {
            stopReason = event.stopReason;
            usage = addUsage(usage, event.usage);
          }
        }
      } catch (error) {
        // A failed call still reports the usage it consumed, aborts included.
        if (error instanceof AiClientError) usage = addUsage(usage, error.usage);
        throw error;
      }
      rawOutputs.push(output);
      return { output, stopReason };
    },
    finish(outcome: ProposalOutcome): Proposal {
      return { outcome, rawOutputs, usage };
    },
  };
}

function addUsage(a: Usage, b: Usage): Usage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadInputTokens: a.cacheReadInputTokens + b.cacheReadInputTokens,
    cacheCreationInputTokens: a.cacheCreationInputTokens + b.cacheCreationInputTokens,
  };
}
