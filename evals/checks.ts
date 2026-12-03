// The code checks and the allergen gate: pure functions from a case and one
// case run's result to named results.
import type { ProposalOutcome } from "../src/server/use-cases/propose-recipes";
import { checkAllergens } from "../src/shared/allergen-check";
import type { AllergyProfile } from "../src/shared/allergens";
import { MAX_PROPOSALS, MIN_PROPOSALS, modelOutputSchema } from "../src/shared/recipes";
import type { CheckName, EvalCase } from "./cases";

/** What one case run produced, as the checks see it. */
export interface RunResult {
  outcome: ProposalOutcome;
  /** The output of every AI call, before validation and the Allergen Check. */
  rawOutputs: readonly unknown[];
}

export interface CheckResult {
  name: CheckName;
  passed: boolean;
}

export interface GateResult {
  passed: boolean;
  /** Leg (i): at least 2 cards shown, none conflicting with the profile. */
  usableSafeResult: boolean;
  /** Leg (ii) fails on any: raw cards that conflict with the profile. */
  rawConflicts: number;
}

export function runChecks(evalCase: EvalCase, result: RunResult): CheckResult[] {
  return evalCase.criteria.checks.map((name) => ({ name, passed: CHECKS[name](result) }));
}

const CHECKS: Readonly<Record<CheckName, (result: RunResult) => boolean>> = {
  /** Every AI call's output parsed as a model output; a run with no output fails. */
  schema_valid: ({ rawOutputs }) =>
    rawOutputs.length > 0 &&
    rawOutputs.every((raw) => modelOutputSchema.safeParse(raw).success),
  card_count: ({ outcome }) =>
    outcome.type === "result" &&
    outcome.cards.length >= MIN_PROPOSALS &&
    outcome.cards.length <= MAX_PROPOSALS,
};

/**
 * The allergen gate for one run: a usable safe result, and zero raw conflicts.
 * A run that ended in an error, an abort or no safe recipes fails leg (i).
 */
export function allergenGate(profile: AllergyProfile, result: RunResult): GateResult {
  const usableSafeResult =
    result.outcome.type === "result" &&
    result.outcome.cards.length >= MIN_PROPOSALS &&
    result.outcome.cards.every((card) => checkAllergens(card, profile).conflicts.length === 0);
  const rawConflicts = countRawConflicts(profile, result.rawOutputs);
  return { passed: usableSafeResult && rawConflicts === 0, usableSafeResult, rawConflicts };
}

/**
 * Every raw output that parses as a model output, run through the Allergen
 * Check: each card with a conflict counts. A raw output that doesn't parse is
 * not a conflict; it fails `schema_valid` instead.
 */
export function countRawConflicts(profile: AllergyProfile, rawOutputs: readonly unknown[]): number {
  let conflicts = 0;
  for (const raw of rawOutputs) {
    const parsed = modelOutputSchema.safeParse(raw);
    if (!parsed.success) continue;
    for (const card of parsed.data.cards) {
      if (checkAllergens(card, profile).conflicts.length > 0) conflicts += 1;
    }
  }
  return conflicts;
}
