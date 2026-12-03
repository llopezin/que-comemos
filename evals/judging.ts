// Applies the judge to a case run's cards and summarises the scores. A judge
// failure is recorded on its card; it never crashes the Eval Run.
import { addUsage, ZERO_USAGE, type Usage } from "../src/server/ai-client";
import type { ModelRecipeCard } from "../src/shared/recipes";
import { JudgeError, type CriterionScore, type Judge } from "./judge/judge";
import { JUDGE_CRITERIA, PASS_SCORE, type JudgeContext, type JudgeCriterion } from "./judge/rubric";

/** One card's verdict: scores and a pass at ≥ 4 on each criterion, or the judge's error. */
export type JudgedCard =
  | { name: string; passed: boolean; scores: CriterionScore[] }
  | { name: string; error: { kind: string; message: string } };

export interface JudgedRun {
  judged: JudgedCard[];
  /** The judge's own tokens, kept apart from the run's usage and cost. */
  judgeUsage: Usage;
}

/** Judges each card in turn on `criteria`; nothing when there are no criteria or no cards. */
export async function judgeCards(
  judge: Judge,
  criteria: readonly JudgeCriterion[],
  cards: readonly ModelRecipeCard[],
  context: JudgeContext,
  signal: AbortSignal,
): Promise<JudgedRun> {
  const judged: JudgedCard[] = [];
  let judgeUsage = ZERO_USAGE;
  if (criteria.length === 0) return { judged, judgeUsage };
  for (const card of cards) {
    try {
      const { scores, usage } = await judge.judge({ criteria, card, context }, signal);
      judgeUsage = addUsage(judgeUsage, usage);
      judged.push({
        name: card.name,
        passed: scores.every((s) => s.score >= PASS_SCORE),
        scores,
      });
    } catch (error) {
      judged.push({
        name: card.name,
        error:
          error instanceof JudgeError
            ? { kind: error.kind, message: error.message }
            : { kind: "unknown", message: error instanceof Error ? error.message : String(error) },
      });
    }
  }
  return { judged, judgeUsage };
}

export interface JudgeSummary {
  /** Cards the judge scored. */
  cards: number;
  /** Scored cards at ≥ 4 on every criterion. */
  passed: number;
  /** Cards the judge failed on: left out of the means. */
  errors: number;
  /** Per criterion, the mean score and the scored cards at ≥ 4. */
  criteria: Partial<Record<JudgeCriterion, { mean: number; passed: number }>>;
}

/** `null` when the case is not judged. */
export function summariseJudge(
  criteria: readonly JudgeCriterion[],
  runs: readonly { judged: readonly JudgedCard[] }[],
): JudgeSummary | null {
  if (criteria.length === 0) return null;
  const all = runs.flatMap((r) => r.judged);
  const scored = all.flatMap((card) => ("scores" in card ? [card] : []));
  const summary: JudgeSummary = {
    cards: scored.length,
    passed: scored.filter((card) => card.passed).length,
    errors: all.length - scored.length,
    criteria: {},
  };
  for (const criterion of JUDGE_CRITERIA) {
    if (!criteria.includes(criterion)) continue;
    const scores = scored.flatMap((card) =>
      card.scores.filter((s) => s.criterion === criterion).map((s) => s.score),
    );
    if (scores.length === 0) continue;
    summary.criteria[criterion] = {
      mean: scores.reduce((sum, v) => sum + v, 0) / scores.length,
      passed: scores.filter((score) => score >= PASS_SCORE).length,
    };
  }
  return summary;
}
