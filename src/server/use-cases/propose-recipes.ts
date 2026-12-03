// The proposals use case (ADR 0006): calls the AI Client, validates its
// output and decides what is shown. Evals call it in-process, so it returns
// the raw output of every AI call alongside the outcome.
import type { Counter, Meter } from "@opentelemetry/api";
import type { z } from "zod";
import { checkAllergens } from "../../shared/allergen-check";
import { ALLERGEN_IDS, type AllergenId, type AllergyProfile } from "../../shared/allergens";
import type { IngredientList } from "../../shared/ingredient-list";
import type { ProposalsErrorKind } from "../../shared/proposals";
import {
  modelOutputSchema,
  type ModelOutput,
  type ModelRecipeCard,
  type ShownRecipeCard,
} from "../../shared/recipes";
import {
  AiClientError,
  ZERO_USAGE,
  type AiClient,
  type AiClientErrorKind,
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
  /** The AI Client failed (retries exhausted, timeout…). The route maps the kind to an `error` event. */
  | { type: "ai_client_error"; kind: Exclude<AiClientErrorKind, "aborted"> }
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
    if (!(error instanceof AiClientError)) throw error;
    if (error.kind === "aborted") return calls.finish({ type: "aborted" });
    return calls.finish({ type: "ai_client_error", kind: error.kind });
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
  if (!first.ok) return calls.finish({ type: "error", kind: first.kind });
  if (first.set.cards.length > 0) return calls.finish(shown(first.set));

  // Every card was discarded: one regeneration that avoids what clashed.
  const second = await proposeChecked({ ...base, avoidAllergens: first.set.conflicts });
  if (!second.ok) return calls.finish({ type: "error", kind: second.kind });
  if (second.set.cards.length > 0) return calls.finish(shown(second.set));
  return calls.finish({ type: "no_safe_recipes" });

  /**
   * One validated AI call (with its own correction call when needed), then
   * each card run through the Allergen Check.
   */
  async function proposeChecked(input: ProposeRecipesInput): Promise<Checked> {
    const validated = await validatedCall(calls, counters.schemaFailures, input);
    if (!validated.ok) return validated;
    const set = checkSet(validated.output.cards, request.allergyProfile);
    counters.allergenRejections.add(set.discarded);
    counters.unrecognisedIngredients.add(set.unrecognised);
    return { ok: true, set };
  }
}

/** The most validation issues a correction call carries. */
const MAX_CORRECTION_ISSUES = 10;

type ValidationFailure = {
  ok: false;
  kind: Extract<ProposalsErrorKind, "invalid_output" | "refusal">;
};

type Validated = { ok: true; output: ModelOutput } | ValidationFailure;

type Checked = { ok: true; set: CheckedSet } | ValidationFailure;

/**
 * One AI call and its validation, with one correction call when the output is
 * invalid (an empty output with `end_turn` included). A refusal or `max_tokens`
 * is never corrected.
 */
async function validatedCall(
  calls: CallLog,
  schemaFailures: Counter,
  input: ProposeRecipesInput,
): Promise<Validated> {
  let correction: string | undefined;
  for (;;) {
    const { output, stopReason } = await calls.call(
      correction === undefined ? input : { ...input, correction },
    );
    if (stopReason === "refusal") return { ok: false, kind: "refusal" };
    if (stopReason === "max_tokens") return { ok: false, kind: "invalid_output" };

    const parsed = modelOutputSchema.safeParse(output);
    if (parsed.success) return { ok: true, output: parsed.data };
    schemaFailures.add(1);
    if (correction !== undefined) return { ok: false, kind: "invalid_output" };
    correction = describeIssues(parsed.error.issues);
  }
}

/** Up to 10 issues as `path: message`. Zod's messages name types and bounds, never the values. */
function describeIssues(issues: readonly z.core.$ZodIssue[]): string {
  return issues
    .slice(0, MAX_CORRECTION_ISSUES)
    .map((issue) => `${issue.path.map(String).join(".") || "(root)"}: ${issue.message}`)
    .join("\n");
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
