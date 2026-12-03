// The human-review sample and the calibration set share one entry shape: a
// card, its context, and the human's scores and note. `--update-baseline`
// writes the sample with blank human fields; once filled in, `pnpm
// eval:calibrate --append` copies its entries into the calibration set.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse, stringify } from "yaml";
import { z } from "zod";
import { modelRecipeCardSchema, type ModelRecipeCard } from "../src/shared/recipes";
import { JUDGE_CRITERIA, type JudgeContext, type JudgeCriterion } from "./judge/rubric";
import type { Report } from "./report";

export const REVIEWS_DIR = path.join("evals", "reviews");

const scoreSchema = z.number().int().min(1).max(5);

const contextSchema = z.strictObject({
  ingredientList: z.string().optional(),
  request: z.string().optional(),
  originalCard: modelRecipeCardSchema.optional(),
});

const judgeScoresSchema = z.array(
  z.object({
    criterion: z.enum(JUDGE_CRITERIA),
    justification: z.string(),
    score: scoreSchema,
  }),
);

/** One review entry. Its human scores are blank (`null`) until someone fills them in. */
const reviewEntrySchema = z.looseObject({
  id: z.string().min(1),
  card: modelRecipeCardSchema,
  context: contextSchema,
  judge: judgeScoresSchema.nullable().optional(),
  human: z.strictObject({
    scores: z.partialRecord(z.enum(JUDGE_CRITERIA), scoreSchema.nullable()),
    note: z.string().nullable(),
  }),
});

const reviewFileSchema = z.looseObject({
  entries: z.array(reviewEntrySchema),
});

export type ReviewEntry = z.infer<typeof reviewEntrySchema>;
export type ReviewFile = z.infer<typeof reviewFileSchema>;

/** A calibration entry: a review entry with every human score filled in. Its criteria are the scores' keys. */
export interface CalibrationEntry {
  id: string;
  card: ModelRecipeCard;
  context: JudgeContext;
  human: { scores: Partial<Record<JudgeCriterion, number>>; note: string | null };
}

/** A review or calibration file that doesn't parse. The message is Spanish, for stdout. */
export class ReviewFileError extends Error {
  override readonly name = "ReviewFileError";
}

export async function readReviewFile(file: string): Promise<ReviewFile> {
  return parseReviewFile(path.basename(file), await readFile(file, "utf8"));
}

export function parseReviewFile(name: string, text: string): ReviewFile {
  let data: unknown;
  try {
    data = parse(text);
  } catch (error) {
    throw new ReviewFileError(`${name}: YAML mal formado (${String(error)}).`);
  }
  const parsed = reviewFileSchema.safeParse(data);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `  - ${issue.path.map(String).join(".") || "(raíz)"}: ${issue.message}`)
      .join("\n");
    throw new ReviewFileError(`${name} no es válido:\n${issues}`);
  }
  return parsed.data;
}

/** Entries with a blank human score, by id. */
export function entriesWithBlankScores(file: ReviewFile): string[] {
  return file.entries
    .filter((entry) => {
      const scores = Object.values(entry.human.scores);
      return scores.length === 0 || scores.some((score) => score === null);
    })
    .map((entry) => entry.id);
}

export function hasBlankHumanScores(file: ReviewFile): boolean {
  return entriesWithBlankScores(file).length > 0;
}

/** The entries as calibration entries. Call only when none has a blank score. */
export function toCalibrationEntries(file: ReviewFile): CalibrationEntry[] {
  return file.entries.map((entry) => ({
    id: entry.id,
    card: entry.card,
    context: entry.context,
    human: {
      scores: Object.fromEntries(
        Object.entries(entry.human.scores).flatMap(([criterion, score]) =>
          score === null || score === undefined ? [] : [[criterion, score]],
        ),
      ),
      note: entry.human.note,
    },
  }));
}

// --- The sample ------------------------------------------------------------------

/**
 * One shown card per case, among the cards the judge scored, picked with a
 * seed from `runId` and the case id: the same run always gives the same
 * sample. A case with no scored card gets no entry.
 */
export function reviewSample(
  report: Report,
  contextFor: (caseId: string) => JudgeContext,
): ReviewFile {
  const entries: ReviewEntry[] = [];
  for (const c of report.cases) {
    const candidates = c.runs.flatMap((r) =>
      r.judged.flatMap((judged, i) => {
        const card = r.cardsShown[i];
        return "scores" in judged && card !== undefined
          ? [{ run: r.index, card, scores: judged.scores }]
          : [];
      }),
    );
    if (candidates.length === 0) continue;
    const pick = candidates[seed(`${report.runId}/${c.id}`) % candidates.length];
    if (pick === undefined) continue;
    const { allergens: _union, ...card } = pick.card;
    entries.push({
      id: `${report.runId}/${c.id}`,
      caseId: c.id,
      caseVersion: c.version,
      run: pick.run,
      card: {
        ...card,
        ingredients: card.ingredients.map((line) => ({ ...line, allergens: [...line.allergens] })),
      },
      context: contextFor(c.id),
      judge: pick.scores,
      human: {
        scores: Object.fromEntries(pick.scores.map((s) => [s.criterion, null])),
        note: null,
      },
    });
  }
  return { runId: report.runId, rubricVersion: report.tags.judge.rubricVersion, entries };
}

function seed(text: string): number {
  return createHash("sha256").update(text).digest().readUInt32BE(0);
}

const HEADER = `# Muestra para revisión humana. Puntúa cada criterio de 1 a 5 en human.scores
# (≥ 4 en cada criterio = la ficha pasa) y deja una nota si hace falta. Después:
#   pnpm eval:calibrate -- --append <este archivo>
`;

export function renderReviewFile(file: ReviewFile): string {
  return `${HEADER}${stringify(file, { lineWidth: 0 })}`;
}
