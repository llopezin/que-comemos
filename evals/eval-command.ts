// `pnpm eval` as a function: runs every Eval Case ×N through the server's use
// cases, in-process and below the limiters, with the AI Client the deps
// build. Writes the JSON report, prints the Spanish summary, and returns a
// non-zero exit code unless the allergen gate passed on every run.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { createNoopMeter } from "@opentelemetry/api";
import type { AiClient } from "../src/server/ai-client";
import { loadAiConfig } from "../src/server/ai/config";
import { estimateCost } from "../src/server/ai/cost";
import * as adaptationPrompt from "../src/server/ai/prompts/adaptation";
import * as recipesPrompt from "../src/server/ai/prompts/recipes";
import type { Clock } from "../src/server/deps";
import { proposeRecipes } from "../src/server/use-cases/propose-recipes";
import {
  BASELINE_PATH,
  baselineFromReport,
  compareWithBaseline,
  readBaseline,
  renderComparison,
  writeBaseline,
} from "./baseline";
import { CaseLoadError, loadCases, type EvalCase } from "./cases";
import { allergenGate, runChecks } from "./checks";
import { buildReport, renderSummary, type Report, type RunRecord, type Tags } from "./report";
import type { Judge } from "./judge/judge";
import { RUBRIC_VERSION, type JudgeContext } from "./judge/rubric";
import { judgeCards } from "./judging";
import { renderReviewFile, REVIEWS_DIR, reviewSample } from "./review";
import { timeAiClient } from "./timing";

/** The model per route an Eval Run uses: the flags, or the app's defaults. */
export interface RouteModels {
  recipes: string;
  chat: string;
}

export interface EvalDeps {
  /** Builds the AI Client for one case run. The real one is the Anthropic adapter. */
  aiClientFor(models: RouteModels): AiClient;
  /** Scores the shown cards. The real one is the Anthropic judge in `judge/`. */
  judge: Judge;
  /** The repo root: cases are read from and reports written under `evals/`. */
  rootDir: string;
  clock: Clock;
  /** The short git sha, for the `runId` and the tags. */
  gitSha: string;
  stdout: { write(text: string): void };
  env: Readonly<Record<string, string | undefined>>;
}

export const EXIT_OK = 0;
/** The allergen gate failed on at least one run. */
export const EXIT_GATE_FAILED = 1;
/** Nothing ran: bad flags, no key, or a malformed case. */
export const EXIT_USAGE = 2;

const DEFAULT_RUNS = 3;
const CONCURRENCY = 3;

export async function run(argv: readonly string[], deps: EvalDeps): Promise<number> {
  const flags = parseFlags(argv);
  if (typeof flags === "string") {
    deps.stdout.write(`${flags}\n`);
    return EXIT_USAGE;
  }

  if ((deps.env.ANTHROPIC_API_KEY ?? "").trim() === "") {
    deps.stdout.write(
      "Falta ANTHROPIC_API_KEY. Las evaluaciones llaman a la API real de Claude: añade la clave a .env y vuelve a ejecutar `pnpm eval`.\n",
    );
    return EXIT_USAGE;
  }

  let cases: EvalCase[];
  try {
    cases = await loadCases(path.join(deps.rootDir, "evals", "cases"));
  } catch (error) {
    if (!(error instanceof CaseLoadError)) throw error;
    deps.stdout.write(`${error.message}\n`);
    return EXIT_USAGE;
  }

  const defaults = loadAiConfig(deps.env);
  const models: RouteModels = {
    recipes: flags.modelRecipes ?? defaults.recipesModel,
    chat: flags.modelChat ?? defaults.adaptationModel,
  };
  const startedAt = deps.clock.now();
  const runId = `${compactTimestamp(startedAt)}-${deps.gitSha}`;
  const tags: Tags = {
    runId,
    gitSha: deps.gitSha,
    routes: {
      recipes: { promptVersion: recipesPrompt.PROMPT_VERSION, model: models.recipes },
      chat: { promptVersion: adaptationPrompt.PROMPT_VERSION, model: models.chat },
    },
    judge: { model: deps.judge.model, rubricVersion: RUBRIC_VERSION },
  };

  const jobs = cases.flatMap((evalCase) =>
    Array.from({ length: flags.runs }, (_, i) => ({ evalCase, index: i + 1 })),
  );
  const records = await pool(jobs, CONCURRENCY, ({ evalCase, index }) =>
    runCase(evalCase, index, models, deps),
  );

  const report = buildReport(
    startedAt,
    tags,
    cases.map((evalCase) => ({
      id: evalCase.id,
      version: evalCase.version,
      situation: evalCase.situation,
      route: "recipes" as const,
      judgeCriteria: evalCase.criteria.judge,
      runs: records.filter((_, i) => jobs[i]?.evalCase === evalCase),
    })),
  );

  const reportPath = path.join("evals", "reports", `${runId}.json`);
  await mkdir(path.join(deps.rootDir, "evals", "reports"), { recursive: true });
  await writeFile(path.join(deps.rootDir, reportPath), `${JSON.stringify(report, null, 2)}\n`);
  deps.stdout.write(renderSummary(report, reportPath));
  await compareAndUpdateBaseline(report, cases, flags.updateBaseline, deps);

  return report.gatePassed ? EXIT_OK : EXIT_GATE_FAILED;
}

/**
 * Prints the ⚠ comparison with the current Baseline, then, with
 * `--update-baseline` and a passing gate, makes this run the Baseline and
 * writes its human-review sample. The flags never change the exit code.
 */
async function compareAndUpdateBaseline(
  report: Report,
  cases: readonly EvalCase[],
  update: boolean,
  deps: EvalDeps,
): Promise<void> {
  try {
    const baseline = await readBaseline(deps.rootDir);
    deps.stdout.write(renderComparison(await compareWithBaseline(deps.rootDir, report, baseline)));
  } catch (error) {
    deps.stdout.write(
      `No se puede comparar con la Baseline: ${error instanceof Error ? error.message : String(error)}\n\n`,
    );
  }
  if (!update) return;
  if (!report.gatePassed) {
    deps.stdout.write(
      "No se actualiza la Baseline: la puerta de alérgenos ha fallado en esta ejecución.\n",
    );
    return;
  }
  const reviewFile = path.join(REVIEWS_DIR, `${report.runId}.yaml`);
  const sample = reviewSample(report, (caseId) => {
    const evalCase = cases.find((c) => c.id === caseId);
    return evalCase === undefined ? {} : judgeContext(evalCase);
  });
  await mkdir(path.join(deps.rootDir, REVIEWS_DIR), { recursive: true });
  await writeFile(path.join(deps.rootDir, reviewFile), renderReviewFile(sample));
  await writeBaseline(deps.rootDir, baselineFromReport(report, reviewFile));
  deps.stdout.write(
    `Baseline actualizada: \`${BASELINE_PATH}\`. Muestra para revisión humana (${String(sample.entries.length)} fichas): \`${reviewFile}\`.\n`,
  );
}

/** What the judge, and the review sample, see of a case beyond the card. */
function judgeContext(evalCase: EvalCase): JudgeContext {
  return { ingredientList: evalCase.input.ingredientList };
}

/** One case run: the proposals use case through a timed AI Client, then the checks and the gate. */
async function runCase(
  evalCase: EvalCase,
  index: number,
  models: RouteModels,
  deps: EvalDeps,
): Promise<RunRecord> {
  const timed = timeAiClient(deps.aiClientFor(models), deps.clock);
  const signal = new AbortController().signal;
  const startedAt = deps.clock.now().getTime();
  const { outcome, rawOutputs, usage } = await proposeRecipes(
    // The evals don't export the app's counters.
    { aiClient: timed.client, meter: createNoopMeter() },
    {
      ingredientList: evalCase.input.ingredientList,
      allergyProfile: evalCase.input.allergyProfile,
    },
    signal,
  );
  const latencyMs = deps.clock.now().getTime() - startedAt;
  const result = { outcome, rawOutputs };
  const cardsShown = outcome.type === "result" ? outcome.cards : [];
  const { judged, judgeUsage } = await judgeCards(
    deps.judge,
    evalCase.criteria.judge,
    cardsShown,
    judgeContext(evalCase),
    signal,
  );

  return {
    index,
    outcome:
      outcome.type === "error" || outcome.type === "ai_client_error"
        ? { type: outcome.type, kind: outcome.kind }
        : { type: outcome.type },
    gate: allergenGate(evalCase.input.allergyProfile, result),
    checks: runChecks(evalCase, result),
    discarded: outcome.type === "result" ? outcome.discarded : null,
    cardsShown,
    usage,
    costUsd: estimateCost(models.recipes, usage) ?? null,
    ttftMs: timed.calls[0]?.ttftMs ?? null,
    latencyMs,
    calls: [...timed.calls],
    judged,
    judgeUsage,
  };
}

interface Flags {
  runs: number;
  modelRecipes: string | undefined;
  modelChat: string | undefined;
  /** `--update-baseline`: make this run the Baseline if the gate passed. */
  updateBaseline: boolean;
}

/** The flags, or a Spanish error message. */
function parseFlags(argv: readonly string[]): Flags | string {
  // `pnpm eval -- --runs 1` passes the separator through.
  const args = argv[0] === "--" ? argv.slice(1) : [...argv];
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: {
        runs: { type: "string" },
        "model-recipes": { type: "string" },
        "model-chat": { type: "string" },
        "update-baseline": { type: "boolean" },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    return `Argumentos no válidos: ${error instanceof Error ? error.message : String(error)}`;
  }
  const runs = values.runs === undefined ? DEFAULT_RUNS : Number(values.runs);
  if (!Number.isInteger(runs) || runs < 1) {
    return `--runs debe ser un entero positivo, no «${values.runs ?? ""}».`;
  }
  return {
    runs,
    modelRecipes: nonBlank(values["model-recipes"]),
    modelChat: nonBlank(values["model-chat"]),
    updateBaseline: values["update-baseline"] ?? false,
  };
}

function nonBlank(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

/** `2026-12-03T10:15:00.000Z` → `20261203T101500Z`. */
function compactTimestamp(date: Date): string {
  return date
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z")
    .replace(/[-:]/g, "");
}

/** Maps `items` with at most `limit` in flight, starting them in order. Results keep `items`' order. */
async function pool<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < items.length) {
      const i = next++;
      results[i] = await work(items[i] as T);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
