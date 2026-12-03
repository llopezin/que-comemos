// The proposals use case (ADR 0006): calls the AI Client, validates its
// output and decides what is shown. Evals call it in-process, so it returns
// the raw output of every AI call alongside the outcome.
import type { Counter, Meter } from "@opentelemetry/api";
import type { z } from "zod";
import { ALLERGEN_IDS, type AllergyProfile } from "../../shared/allergens";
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
  try {
    return await propose(deps, calls, request);
  } catch (error) {
    if (!(error instanceof AiClientError)) throw error;
    if (error.kind === "aborted") return calls.finish({ type: "aborted" });
    return calls.finish({ type: "ai_client_error", kind: error.kind });
  }
}

async function propose(
  deps: ProposeRecipesDeps,
  calls: CallLog,
  request: ProposeRecipesRequest,
): Promise<Proposal> {
  const schemaFailures = deps.meter.createCounter(SCHEMA_FAILURES, {
    description: "Model outputs that failed validation",
  });

  const validated = await validatedCall(calls, schemaFailures, {
    ingredientList: request.ingredientList,
    allergyProfile: request.allergyProfile,
  });
  if (!validated.ok) return calls.finish({ type: "error", kind: validated.kind });

  const shown = validated.output.cards.map(toShownCard);
  return calls.finish({ type: "result", cards: shown, discarded: 0 });
}

const SCHEMA_FAILURES = "quecomemos.recipe.schema_failures";

/** The most validation issues a correction call carries. */
const MAX_CORRECTION_ISSUES = 10;

type Validated =
  | { ok: true; output: ModelOutput }
  | { ok: false; kind: Extract<ProposalsErrorKind, "invalid_output" | "refusal"> };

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
