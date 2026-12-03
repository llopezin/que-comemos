// The proposals use case (ADR 0006): calls the AI Client, validates its
// output and decides what is shown. Evals call it in-process, so it returns
// the raw output of every AI call alongside the outcome.
import type { Meter } from "@opentelemetry/api";
import { checkAllergens } from "../../shared/allergen-check";
import {
  ALLERGEN_IDS,
  entryAllergen,
  type AllergenId,
  type AllergyProfile,
} from "../../shared/allergens";
import type { IngredientList } from "../../shared/ingredient-list";
import type { ProposalsErrorKind, ResultEventData } from "../../shared/proposals";
import {
  modelOutputSchema,
  type ModelRecipeCard,
  type ShownRecipeCard,
} from "../../shared/recipes";
import {
  AiClientError,
  type AiClient,
  type AiClientErrorKind,
  type ProposeRecipesInput,
} from "../ai-client";
import {
  createCallLog,
  validatedCall,
  type CallLog,
  type Logged,
  type ValidationFailure,
} from "./validated-call";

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
  | ({ type: "result" } & ResultEventData)
  | { type: "no_safe_recipes" }
  | { type: "error"; kind: ProposalsErrorKind }
  /** The AI Client failed (retries exhausted, timeout…). The route maps the kind to an `error` event. */
  | { type: "ai_client_error"; kind: Exclude<AiClientErrorKind, "aborted"> }
  /** The caller's signal aborted the call: the client is gone, so nothing is shown. */
  | { type: "aborted" };

/** The outcome, the output of every AI call before validation and the Allergen Check, and the summed usage. */
export type Proposal = Logged<ProposalOutcome>;

export async function proposeRecipes(
  deps: ProposeRecipesDeps,
  request: ProposeRecipesRequest,
  signal: AbortSignal,
): Promise<Proposal> {
  const calls = createCallLog<ProposalOutcome>(signal);
  const counters = createCounters(deps.meter);
  try {
    return await propose(deps.aiClient, calls, counters, request);
  } catch (error) {
    if (!(error instanceof AiClientError)) throw error;
    if (error.kind === "aborted") return calls.finish({ type: "aborted" });
    return calls.finish({ type: "ai_client_error", kind: error.kind });
  }
}

async function propose(
  aiClient: AiClient,
  calls: CallLog<ProposalOutcome>,
  counters: Counters,
  request: ProposeRecipesRequest,
): Promise<Proposal> {
  const base: ProposeRecipesInput = {
    ingredientList: request.ingredientList,
    allergyProfile: request.allergyProfile,
  };

  const first = await proposeChecked(base);
  if (!first.ok) return calls.finish({ type: "error", kind: first.kind });
  if (first.set.cards.length > 0) return calls.finish(shown(first.set));

  // Every card was discarded: one regeneration that avoids what clashed.
  const avoidAllergens = request.allergyProfile.filter((entry) =>
    first.set.conflicts.includes(entryAllergen(entry)),
  );
  const second = await proposeChecked({ ...base, avoidAllergens });
  if (!second.ok) return calls.finish({ type: "error", kind: second.kind });
  if (second.set.cards.length > 0) return calls.finish(shown(second.set));
  return calls.finish({ type: "no_safe_recipes" });

  /**
   * One validated AI call (with its own correction call when needed), then
   * each card run through the Allergen Check.
   */
  async function proposeChecked(input: ProposeRecipesInput): Promise<Checked> {
    const validated = await validatedCall(
      (correction) =>
        calls.call((options) =>
          aiClient.proposeRecipes(
            correction === undefined ? input : { ...input, correction },
            options,
          ),
        ),
      { schema: modelOutputSchema, schemaFailures: counters.schemaFailures },
    );
    if (!validated.ok) return validated;
    const set = checkSet(validated.output.cards, request.allergyProfile);
    counters.allergenRejections.add(set.discarded);
    counters.unrecognisedIngredients.add(set.unrecognised);
    return { ok: true, set };
  }
}

type Checked = { ok: true; set: CheckedSet } | ValidationFailure;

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

/** No attributes on any: nothing derived from the Allergy Profile or the list (ADR 0003). */
function createCounters(meter: Meter) {
  return {
    schemaFailures: meter.createCounter("quecomemos.recipe.schema_failures", {
      description: "Model outputs that failed validation",
    }),
    allergenRejections: meter.createCounter("quecomemos.recipe.allergen_rejections", {
      description: "Proposed Recipe Cards the Allergen Check discarded",
    }),
    unrecognisedIngredients: meter.createCounter("quecomemos.recipe.unrecognised_ingredients", {
      description: "Ingredient lines the allergen dictionary did not recognise",
    }),
  };
}
