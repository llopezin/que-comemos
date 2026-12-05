// `pnpm eval:calibrate` as a function: runs the judge 3× on every
// hand-labelled entry in `evals/calibration/*.yaml` and says whether it agrees
// with the human well enough to be trusted. `--append <review.yaml>` copies a
// filled-in human-review sample into the calibration set instead.
import { readdir, readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  EXIT_NOT_CALIBRATED,
  EXIT_OK,
  EXIT_USAGE,
  missingApiKeys,
  missingApiKeysMessage,
  uncataloguedModel,
} from "./common";
import { JUDGE_MODEL, JudgeError, type Judge } from "./judge/judge";
import { noJudge } from "./judge/judges";
import { JUDGE_CRITERIA, PASS_SCORE, RUBRIC_VERSION, type JudgeCriterion } from "./judge/rubric";
import { CRITERION_LABELS } from "./report";
import {
  entriesWithBlankScores,
  parseReviewFile,
  ReviewFileError,
  toCalibrationEntries,
  type CalibrationEntry,
} from "./review";

export const CALIBRATION_DIR = path.join("evals", "calibration");

/** The flags `pnpm eval:calibrate` accepts, as `parseArgs` reads them. */
export const CALIBRATE_OPTIONS = {
  append: { type: "string" },
  judge: { type: "string" },
  concurrency: { type: "string" },
} as const;

export interface CalibrateDeps {
  /**
   * The judge to calibrate, for a catalogued judge model. The real one picks
   * the Anthropic or Groq judge in `judge/` by the model's provider.
   */
  judgeFor(model: string): Judge;
  /** The repo root: the calibration set is read from `evals/calibration/`. */
  rootDir: string;
  stdout: { write(text: string): void };
  env: Readonly<Record<string, string | undefined>>;
}

/** The judge runs this many times per entry; its score per criterion is the median. */
const JUDGE_RUNS = 3;
/** An entry's judge calls in flight at once, unless `--concurrency` says otherwise. */
const DEFAULT_CONCURRENCY = JUDGE_RUNS;
/** Calibrated when at least 9 in 10 entries agree. */
const AGREEMENT_NUMERATOR = 9;
const AGREEMENT_DENOMINATOR = 10;
/** The judge agrees on a criterion within this many points of the human. */
const TOLERANCE = 1;

export async function run(argv: readonly string[], deps: CalibrateDeps): Promise<number> {
  const args = argv[0] === "--" ? argv.slice(1) : [...argv];
  let append: string | undefined;
  let judge: string | undefined;
  let concurrencyFlag: string | undefined;
  try {
    ({
      values: { append, judge, concurrency: concurrencyFlag },
    } = parseArgs({
      args,
      options: CALIBRATE_OPTIONS,
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    deps.stdout.write(
      `Argumentos no válidos: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return EXIT_USAGE;
  }

  const concurrency =
    concurrencyFlag === undefined ? DEFAULT_CONCURRENCY : Number(concurrencyFlag);
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    deps.stdout.write(
      `--concurrency debe ser un entero positivo, no «${concurrencyFlag ?? ""}».\n`,
    );
    return EXIT_USAGE;
  }

  const judgeModel = judge === undefined || judge.trim() === "" ? JUDGE_MODEL : judge.trim();
  const uncatalogued = uncataloguedModel("--judge", judgeModel) ?? noJudge(judgeModel);
  if (uncatalogued !== undefined) {
    deps.stdout.write(`${uncatalogued}\n`);
    return EXIT_USAGE;
  }

  try {
    if (append !== undefined) return await appendReview(append, deps);
    return await calibrate(judgeModel, concurrency, deps);
  } catch (error) {
    if (!(error instanceof ReviewFileError)) throw error;
    deps.stdout.write(`${error.message}\n`);
    return EXIT_USAGE;
  }
}

// --- Calibrating ---------------------------------------------------------------

interface Verdict {
  id: string;
  agrees: boolean;
  /** Why it disagrees, for the list; empty when it agrees. */
  reasons: string;
}

async function calibrate(
  judgeModel: string,
  concurrency: number,
  deps: CalibrateDeps,
): Promise<number> {
  const entries = (await loadCalibrationSet(deps.rootDir)).flatMap((f) => f.entries);
  if (entries.length === 0) {
    deps.stdout.write(
      `El conjunto de calibración está vacío: no hay entradas en \`${CALIBRATION_DIR}/*.yaml\`. Puntúa una muestra de \`evals/reviews/\` (la escribe \`pnpm eval -- --update-baseline\`) y añádela con \`pnpm eval:calibrate -- --append <archivo>\`.\n`,
    );
    return EXIT_OK;
  }
  const missing = missingApiKeys(deps.env, [judgeModel]);
  if (missing.length > 0) {
    deps.stdout.write(`${missingApiKeysMessage(missing, "pnpm eval:calibrate")}\n`);
    return EXIT_USAGE;
  }

  const judge = deps.judgeFor(judgeModel);
  const verdicts: Verdict[] = [];
  for (const entry of entries) verdicts.push(await judgeEntry(entry, judge, concurrency));

  const agreeing = verdicts.filter((v) => v.agrees).length;
  const calibrated = agreeing * AGREEMENT_DENOMINATOR >= entries.length * AGREEMENT_NUMERATOR;
  const percent = Math.floor((agreeing / entries.length) * 100);
  const lines = [
    `# Calibración del juez \`${RUBRIC_VERSION}\` con \`${judge.model}\``,
    "",
    `${String(entries.length)} entradas, ${String(JUDGE_RUNS)} ejecuciones del juez por entrada (se toma la mediana).`,
    "",
    `Coinciden ${String(agreeing)}/${String(entries.length)} entradas (${String(percent)} %): ${
      calibrated
        ? "el juez está calibrado."
        : "el juez no está calibrado (hace falta un 90 % a ±1 en cada criterio y el mismo veredicto)."
    }`,
  ];
  const disagreeing = verdicts.filter((v) => !v.agrees);
  if (disagreeing.length > 0) {
    lines.push("", "Entradas en desacuerdo:", ...disagreeing.map((v) => `- ${v.id}: ${v.reasons}`));
  }
  deps.stdout.write(`${lines.join("\n")}\n`);
  return calibrated ? EXIT_OK : EXIT_NOT_CALIBRATED;
}

/**
 * Runs the judge 3× on the entry's criteria and compares the median per
 * criterion with the human: within ±1 on every criterion, and the same
 * pass/fail verdict. Any judge failure makes the entry disagree.
 */
async function judgeEntry(
  entry: CalibrationEntry,
  judge: Judge,
  concurrency: number,
): Promise<Verdict> {
  const criteria = JUDGE_CRITERIA.filter((c) => entry.human.scores[c] !== undefined);
  const signal = new AbortController().signal;
  const once = () => judge.judge({ criteria, card: entry.card, context: entry.context }, signal);
  const runs: PromiseSettledResult<Awaited<ReturnType<typeof once>>>[] = [];
  // In batches of `concurrency`: 3 at once by default, one at a time for a low token quota.
  for (let done = 0; done < JUDGE_RUNS; done += concurrency) {
    const batch = Math.min(concurrency, JUDGE_RUNS - done);
    runs.push(...(await Promise.allSettled(Array.from({ length: batch }, once))));
  }
  const failure = runs.find((r) => r.status === "rejected");
  if (failure !== undefined) {
    const error: unknown = failure.reason;
    const detail =
      error instanceof JudgeError
        ? `${error.kind}: ${error.message}`
        : error instanceof Error
          ? error.message
          : String(error);
    return { id: entry.id, agrees: false, reasons: `error del juez (${detail})` };
  }

  const compared = criteria.map((criterion) => {
    const scores = runs.map((r) =>
      r.status === "fulfilled"
        ? (r.value.scores.find((s) => s.criterion === criterion)?.score ?? 0)
        : 0,
    );
    return {
      criterion,
      scores,
      judge: median(scores),
      human: entry.human.scores[criterion] ?? 0,
    };
  });
  const apart = compared.filter((c) => Math.abs(c.judge - c.human) > TOLERANCE);
  const humanPasses = compared.every((c) => c.human >= PASS_SCORE);
  const judgePasses = compared.every((c) => c.judge >= PASS_SCORE);

  const reasons = apart.map(
    (c) =>
      `${label(c.criterion)}: humano ${String(c.human)}, juez ${String(c.judge)} (${c.scores.join(", ")})`,
  );
  if (humanPasses !== judgePasses) {
    const verdict = `veredicto: humano ${passes(humanPasses)}, juez ${passes(judgePasses)}`;
    reasons.push(
      apart.length > 0
        ? verdict
        : `${verdict} (${compared
            .map((c) => `${label(c.criterion)}: humano ${String(c.human)}, juez ${String(c.judge)}`)
            .join("; ")})`,
    );
  }
  return { id: entry.id, agrees: reasons.length === 0, reasons: reasons.join("; ") };
}

/** Of an odd count: always one of the scores. */
function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function label(criterion: JudgeCriterion): string {
  return CRITERION_LABELS[criterion];
}

function passes(passed: boolean): string {
  return passed ? "pasa" : "no pasa";
}

// --- The calibration set ---------------------------------------------------------

interface CalibrationFile {
  name: string;
  entries: CalibrationEntry[];
}

/** Every `.yaml`/`.yml` file in `evals/calibration/`, sorted; none when the folder doesn't exist. */
async function loadCalibrationSet(rootDir: string): Promise<CalibrationFile[]> {
  const dir = path.join(rootDir, CALIBRATION_DIR);
  let names: string[];
  try {
    names = (await readdir(dir)).filter((name) => /\.ya?ml$/.test(name)).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const files: CalibrationFile[] = [];
  const seen = new Set<string>();
  for (const name of names) {
    const file = parseReviewFile(name, await readFile(path.join(dir, name), "utf8"));
    const blank = entriesWithBlankScores(file);
    if (blank.length > 0) {
      throw new ReviewFileError(
        `${name}: faltan puntuaciones humanas en ${blank.join(", ")}. Una entrada de calibración necesita todas.`,
      );
    }
    for (const entry of file.entries) {
      if (seen.has(entry.id)) {
        throw new ReviewFileError(`${name}: la entrada ${entry.id} ya está en otro archivo.`);
      }
      seen.add(entry.id);
    }
    files.push({ name, entries: toCalibrationEntries(file) });
  }
  return files;
}

// --- Appending a review ------------------------------------------------------------

async function appendReview(reviewPath: string, deps: CalibrateDeps): Promise<number> {
  let text: string;
  try {
    text = await readFile(path.resolve(deps.rootDir, reviewPath), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    deps.stdout.write(`No se encuentra ${reviewPath}.\n`);
    return EXIT_USAGE;
  }
  const name = path.basename(reviewPath);
  const review = parseReviewFile(name, text);
  const blank = entriesWithBlankScores(review);
  if (blank.length > 0) {
    deps.stdout.write(
      `No se añade nada: faltan puntuaciones humanas en ${blank.join(", ")}. Puntúa cada criterio de 1 a 5 y vuelve a intentarlo.\n`,
    );
    return EXIT_USAGE;
  }

  const existing = await loadCalibrationSet(deps.rootDir);
  if (existing.some((f) => f.name === name)) {
    deps.stdout.write(`No se añade nada: ${name} ya está en el conjunto de calibración.\n`);
    return EXIT_USAGE;
  }
  const ids = new Set(existing.flatMap((f) => f.entries.map((e) => e.id)));
  const repeated = review.entries.filter((e) => ids.has(e.id)).map((e) => e.id);
  if (repeated.length > 0) {
    deps.stdout.write(
      `No se añade nada: ${repeated.join(", ")} ya está en el conjunto de calibración.\n`,
    );
    return EXIT_USAGE;
  }

  const target = path.join(CALIBRATION_DIR, name);
  await mkdir(path.join(deps.rootDir, CALIBRATION_DIR), { recursive: true });
  // Copied as written: the human's notes and comments are kept.
  await writeFile(path.join(deps.rootDir, target), text);
  deps.stdout.write(
    `Añadidas ${String(review.entries.length)} entradas al conjunto de calibración: \`${target}\`.\n`,
  );
  return EXIT_OK;
}
