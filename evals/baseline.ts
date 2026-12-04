// The Baseline: the committed reference an Eval Run is compared with, per
// case. Written only by `--update-baseline`, and only when the gate passed.
// The ⚠ flags never change the exit code: only the allergen gate blocks.
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { CaseSummary, Report, Route, Tags } from "./report";
import { CHECK_LABELS, CRITERION_LABELS, fraction, seconds, usd } from "./report";
import { hasBlankHumanScores, readReviewFile } from "./review";

export const BASELINE_PATH = path.join("evals", "baseline.json");

export interface BaselineCase {
  id: string;
  version: number;
  situation: string;
  route: Route;
  summary: CaseSummary;
}

export interface Baseline {
  runId: string;
  createdAt: string;
  tags: Tags;
  /** The human-review sample written with it, relative to the repo root. */
  reviewFile: string;
  cases: BaselineCase[];
}

export function baselineFromReport(report: Report, reviewFile: string): Baseline {
  return {
    runId: report.runId,
    createdAt: report.createdAt,
    tags: report.tags,
    reviewFile,
    cases: report.cases.map(({ id, version, situation, route, summary }) => ({
      id,
      version,
      situation,
      route,
      summary,
    })),
  };
}

export async function writeBaseline(rootDir: string, baseline: Baseline): Promise<void> {
  await writeFile(path.join(rootDir, BASELINE_PATH), `${JSON.stringify(baseline, null, 2)}\n`);
}

const statSchema = z.object({ mean: z.number(), p50: z.number() });

/** What the comparison reads of a Baseline; the rest of the file is kept as written. */
const baselineSchema = z.looseObject({
  runId: z.string(),
  /** Only the judge model is read: judge flags compare only under the same judge. */
  tags: z.looseObject({ judge: z.looseObject({ model: z.string() }) }),
  reviewFile: z.string(),
  cases: z.array(
    z.looseObject({
      id: z.string(),
      version: z.number(),
      summary: z.looseObject({
        runs: z.number(),
        gatePassed: z.number(),
        checks: z.record(z.string(), z.number()),
        costUsd: statSchema.nullable(),
        latencyMs: statSchema,
        judge: z
          .looseObject({
            criteria: z.record(z.string(), z.looseObject({ mean: z.number() })),
          })
          .nullable(),
      }),
    }),
  ),
});

type StoredBaseline = z.infer<typeof baselineSchema>;
type StoredSummary = StoredBaseline["cases"][number]["summary"];

/** The Baseline, or `null` when there is none yet. A malformed file throws. */
export async function readBaseline(rootDir: string): Promise<StoredBaseline | null> {
  let text: string;
  try {
    text = await readFile(path.join(rootDir, BASELINE_PATH), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const parsed = baselineSchema.safeParse(JSON.parse(text));
  if (!parsed.success) {
    throw new Error(`${BASELINE_PATH} no es una Baseline válida: ${parsed.error.message}`);
  }
  return parsed.data;
}

// --- The comparison ------------------------------------------------------------

/** A rise of this fraction or more in cost or p50 latency raises ⚠. */
const RISE_THRESHOLD = 0.25;
/** A judge mean dropping by this much or more raises ⚠. */
const JUDGE_DROP_THRESHOLD = 0.5;
/** Absorbs float error at the exact thresholds. */
const EPSILON = 1e-9;

export type CaseComparison =
  | { id: string; status: "compared"; flags: string[] }
  | { id: string; status: "not_comparable"; version: number; baselineVersion: number }
  | { id: string; status: "no_reference" };

export interface Comparison {
  /** `null` when there is no Baseline: «sin referencia». */
  baselineRunId: string | null;
  /**
   * When another judge model scored the Baseline, it and the run's: the
   * judge flags are left out. `null` when the judge models match.
   */
  otherJudge: { baseline: string; run: string } | null;
  cases: CaseComparison[];
  /** The Baseline's review file while any of its human scores is blank. */
  pendingReview: string | null;
}

export async function compareWithBaseline(
  rootDir: string,
  report: Report,
  baseline: StoredBaseline | null,
): Promise<Comparison> {
  if (baseline === null) {
    return { baselineRunId: null, otherJudge: null, cases: [], pendingReview: null };
  }
  const sameJudge = baseline.tags.judge.model === report.tags.judge.model;
  const cases = report.cases.map((c): CaseComparison => {
    const before = baseline.cases.find((b) => b.id === c.id);
    if (before === undefined) return { id: c.id, status: "no_reference" };
    if (before.version !== c.version) {
      return {
        id: c.id,
        status: "not_comparable",
        version: c.version,
        baselineVersion: before.version,
      };
    }
    return {
      id: c.id,
      status: "compared",
      flags: flagsFor(before.summary, c.summary, sameJudge),
    };
  });
  return {
    baselineRunId: baseline.runId,
    otherJudge: sameJudge
      ? null
      : { baseline: baseline.tags.judge.model, run: report.tags.judge.model },
    cases,
    pendingReview: (await reviewPending(rootDir, baseline.reviewFile)) ? baseline.reviewFile : null,
  };
}

/** A missing or unreadable review file counts as pending: nobody has reviewed it. */
async function reviewPending(rootDir: string, reviewFile: string): Promise<boolean> {
  try {
    return hasBlankHumanScores(await readReviewFile(path.join(rootDir, reviewFile)));
  } catch {
    return true;
  }
}

/** Judge means are compared only when `sameJudge`: another judge's scores aren't a reference. */
function flagsFor(before: StoredSummary, now: CaseSummary, sameJudge: boolean): string[] {
  const flags: string[] = [];

  const passRates: [string, number, number | undefined][] = [
    ["Puerta de alérgenos", now.gatePassed, before.gatePassed],
    ...Object.entries(now.checks).map(([name, passed]): [string, number, number | undefined] => [
      labelOf(CHECK_LABELS, name),
      passed,
      before.checks[name],
    ]),
  ];
  for (const [label, passed, passedBefore] of passRates) {
    if (passedBefore === undefined) continue;
    // A drop of at least one run, scaled to this run's count when the run counts differ.
    const expected = (passedBefore / before.runs) * now.runs;
    if (expected - passed >= 1 - EPSILON) {
      flags.push(
        `${label}: ${fraction(passedBefore, before.runs)} → ${fraction(passed, now.runs)}`,
      );
    }
  }

  const judged = sameJudge ? Object.entries(now.judge?.criteria ?? {}) : [];
  for (const [criterion, stats] of judged) {
    const meanBefore = before.judge?.criteria[criterion]?.mean;
    if (meanBefore === undefined) continue;
    if (meanBefore - stats.mean >= JUDGE_DROP_THRESHOLD - EPSILON) {
      const label = labelOf(CRITERION_LABELS, criterion);
      flags.push(`${label}: media ${meanBefore.toFixed(2)} → ${stats.mean.toFixed(2)}`);
    }
  }

  if (
    // A stored baseline may predate the catalog rule and hold no cost.
    before.costUsd !== null &&
    rose(before.costUsd.mean, now.costUsd.mean)
  ) {
    flags.push(
      `Coste medio por ejecución: ${usd(before.costUsd.mean)} → ${usd(now.costUsd.mean)} (${percent(before.costUsd.mean, now.costUsd.mean)})`,
    );
  }
  if (rose(before.latencyMs.p50, now.latencyMs.p50)) {
    flags.push(
      `Latencia p50: ${seconds(before.latencyMs.p50)} → ${seconds(now.latencyMs.p50)} (${percent(before.latencyMs.p50, now.latencyMs.p50)})`,
    );
  }
  return flags;
}

/** The Spanish label, or the key itself for a check or criterion this build doesn't know. */
function labelOf(labels: Readonly<Record<string, string>>, key: string): string {
  return Object.hasOwn(labels, key) ? (labels[key] as string) : key;
}

/** A rise of ≥ 25 %. A zero reference can't rise by a fraction, so it never flags. */
function rose(before: number, now: number): boolean {
  return before > 0 && now >= before * (1 + RISE_THRESHOLD) - EPSILON;
}

export function renderComparison(comparison: Comparison): string {
  if (comparison.baselineRunId === null) {
    return `Baseline: sin referencia. No hay \`${BASELINE_PATH}\` todavía: se crea con \`pnpm eval -- --update-baseline\`.\n\n`;
  }
  const lines = [`## Comparación con la Baseline \`${comparison.baselineRunId}\``, ""];
  if (comparison.otherJudge !== null) {
    lines.push(
      `La Baseline se puntuó con otro juez (\`${comparison.otherJudge.baseline}\`; esta ejecución, \`${comparison.otherJudge.run}\`): se omiten los avisos del juez.`,
      "",
    );
  }
  for (const c of comparison.cases) {
    switch (c.status) {
      case "no_reference":
        lines.push(`- ${c.id}: sin referencia (no está en la Baseline)`);
        break;
      case "not_comparable":
        lines.push(
          `- ${c.id}: no comparable (caso v${String(c.version)}, la Baseline tiene la v${String(c.baselineVersion)})`,
        );
        break;
      case "compared":
        if (c.flags.length === 0) {
          lines.push(`- ${c.id}: sin avisos`);
        } else {
          lines.push(`- ${c.id}:`, ...c.flags.map((flag) => `  - ⚠ ${flag}`));
        }
        break;
    }
  }
  if (comparison.pendingReview !== null) {
    lines.push("", `revisión humana pendiente: \`${comparison.pendingReview}\``);
  }
  lines.push("", "");
  return lines.join("\n");
}

function percent(before: number, now: number): string {
  return `+${String(Math.round(((now - before) / before) * 100))} %`;
}
