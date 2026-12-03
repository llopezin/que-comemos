// The proposals use case (ADR 0006): calls the AI Client, validates its
// output and decides what is shown. Evals call it in-process, so it returns
// the raw output of every AI call alongside the outcome.
import type { Meter } from "@opentelemetry/api";
import { ALLERGEN_IDS, type AllergyProfile } from "../../shared/allergens";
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
  try {
    return await propose(calls, request);
  } catch (error) {
    if (error instanceof AiClientError && error.kind === "aborted") {
      return calls.finish({ type: "aborted" });
    }
    throw error;
  }
}

async function propose(calls: CallLog, request: ProposeRecipesRequest): Promise<Proposal> {
  const first = await calls.call({
    ingredientList: request.ingredientList,
    allergyProfile: request.allergyProfile,
  });

  const parsed = modelOutputSchema.safeParse(first.output);
  if (!parsed.success) return calls.finish({ type: "error", kind: "invalid_output" });

  const shown = parsed.data.cards.map(toShownCard);
  return calls.finish({ type: "result", cards: shown, discarded: 0 });
}

/**
 * The card as shown: the model card plus its `allergens` union. For now the
 * union is the model's per-line declaration; the Allergen Check replaces this.
 */
function toShownCard(card: ModelRecipeCard): ShownRecipeCard {
  const declared = new Set(card.ingredients.flatMap((line) => line.allergens));
  return { ...card, allergens: ALLERGEN_IDS.filter((id) => declared.has(id)) };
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
