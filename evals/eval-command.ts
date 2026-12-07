// `pnpm eval` as a function: runs every Eval Case ×N through the server's use
// cases, in-process and below the limiters, with the AI Client the deps
// build. Writes the JSON report, prints the Spanish summary, and returns a
// non-zero exit code unless the allergen gate passed on every run.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  createNoopMeter,
  isSpanContextValid,
  SpanStatusCode,
  type TracerProvider,
} from "@opentelemetry/api";
import type { AiClient } from "../src/server/ai-client";
import { loadAiConfig } from "../src/server/ai/config";
import { estimateCost } from "../src/server/ai/cost";
import * as adaptationPrompt from "../src/server/ai/prompts/adaptation";
import * as recipesPrompt from "../src/server/ai/prompts/recipes";
import type { Clock } from "../src/server/deps";
import { adaptRecipe } from "../src/server/use-cases/adapt-recipe";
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
import {
  EVALS_SCOPE,
  EXIT_GATE_FAILED,
  EXIT_OK,
  EXIT_USAGE,
  missingApiKeys,
  missingApiKeysMessage,
  uncataloguedModel,
} from "./common";
import { allergenGate, runChecks, shown, type RunResult } from "./checks";
import { buildReport, renderSummary, type Report, type RunRecord, type Tags } from "./report";
import { JUDGE_MODEL, type Judge } from "./judge/judge";
import { noJudge } from "./judge/judges";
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
  /** Builds the AI Client for one case run. The real one is the app's provider router. */
  aiClientFor(models: RouteModels): AiClient;
  /**
   * The judge that scores the shown cards, for a catalogued judge model. The
   * real one picks the Anthropic or Groq judge in `judge/` by the model's provider.
   */
  judgeFor(model: string): Judge;
  /** The repo root: cases are read from and reports written under `evals/`. */
  rootDir: string;
  clock: Clock;
  /** The short git sha, for the `runId` and the tags. */
  gitSha: string;
  stdout: { write(text: string): void };
  /**
   * Makes each case run's `eval.case_run` root span. The AI Client and the judge
   * get theirs from the same provider, so their spans nest under it.
   */
  tracerProvider: TracerProvider;
  env: Readonly<Record<string, string | undefined>>;
}

const DEFAULT_RUNS = 3;
/** Case runs in flight at once, unless `--concurrency` says otherwise. */
const DEFAULT_CONCURRENCY = 3;

export async function run(argv: readonly string[], deps: EvalDeps): Promise<number> {
  const flags = parseFlags(argv);
  if (typeof flags === "string") {
    deps.stdout.write(`${flags}\n`);
    return EXIT_USAGE;
  }

  if (flags.updateBaseline && flags.caseId !== undefined) {
    deps.stdout.write(
      "--update-baseline necesita todos los casos: no se puede combinar con --case.\n",
    );
    return EXIT_USAGE;
  }

  const defaults = loadAiConfig(deps.env);
  const models: RouteModels = {
    recipes: flags.modelRecipes ?? defaults.recipesModel,
    chat: flags.modelChat ?? defaults.adaptationModel,
  };
  const judgeModel = flags.judge ?? JUDGE_MODEL;
  const uncatalogued = [
    uncataloguedModel("--model-recipes", models.recipes),
    uncataloguedModel("--model-chat", models.chat),
    uncataloguedModel("--judge", judgeModel) ?? noJudge(judgeModel),
  ].find((error) => error !== undefined);
  if (uncatalogued !== undefined) {
    deps.stdout.write(`${uncatalogued}\n`);
    return EXIT_USAGE;
  }

  const missing = missingApiKeys(deps.env, [models.recipes, models.chat, judgeModel]);
  if (missing.length > 0) {
    deps.stdout.write(`${missingApiKeysMessage(missing, "pnpm eval")}\n`);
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
  if (flags.caseId !== undefined) {
    const only = cases.filter((evalCase) => evalCase.id === flags.caseId);
    if (only.length === 0) {
      deps.stdout.write(
        `No hay ningún caso «${flags.caseId}». Casos disponibles: ${cases.map((c) => c.id).join(", ")}.\n`,
      );
      return EXIT_USAGE;
    }
    cases = only;
  }

  const judge = deps.judgeFor(judgeModel);
  const startedAt = deps.clock.now();
  const runId = `${compactTimestamp(startedAt)}-${deps.gitSha}`;
  const tags: Tags = {
    runId,
    gitSha: deps.gitSha,
    routes: {
      recipes: { promptVersion: recipesPrompt.PROMPT_VERSION, model: models.recipes },
      chat: { promptVersion: adaptationPrompt.PROMPT_VERSION, model: models.chat },
    },
    judge: { model: judge.model, rubricVersion: RUBRIC_VERSION },
  };

  const jobs = cases.flatMap((evalCase) =>
    Array.from({ length: flags.runs }, (_, i) => ({ evalCase, index: i + 1 })),
  );
  const records = await pool(jobs, flags.concurrency, ({ evalCase, index }) =>
    tracedRunCase(evalCase, index, runId, models, judge, deps),
  );

  const report = buildReport(
    startedAt,
    tags,
    cases.map((evalCase) => ({
      id: evalCase.id,
      version: evalCase.version,
      situation: evalCase.situation,
      route: evalCase.input.route,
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
function judgeContext({ input }: EvalCase): JudgeContext {
  return input.route === "recipes"
    ? { ingredientList: input.ingredientList }
    : { request: input.message, originalCard: input.card };
}

/**
 * One case run inside its active `eval.case_run` root span. The span carries
 * ids only, never content: no Ingredient List, cards or profile.
 */
function tracedRunCase(
  evalCase: EvalCase,
  index: number,
  runId: string,
  models: RouteModels,
  judge: Judge,
  deps: EvalDeps,
): Promise<RunRecord> {
  const tracer = deps.tracerProvider.getTracer(EVALS_SCOPE);
  return tracer.startActiveSpan(
    "eval.case_run",
    {
      // A root per run, even if the caller has a span active.
      root: true,
      attributes: {
        "quecomemos.eval.run_id": runId,
        "quecomemos.eval.case_id": evalCase.id,
        "quecomemos.eval.case_version": evalCase.version,
        "quecomemos.eval.run_index": index,
      },
    },
    async (span) => {
      try {
        const spanContext = span.spanContext();
        // No SDK (no OTLP endpoint): the span is a no-op and there is no trace to open.
        const traceId = isSpanContextValid(spanContext) ? spanContext.traceId : null;
        return { ...(await runCase(evalCase, index, models, judge, deps)), traceId };
      } catch (error) {
        span.setStatus({ code: SpanStatusCode.ERROR });
        throw error;
      } finally {
        span.end();
      }
    },
  );
}

/**
 * One case run: the case's use case through a timed AI Client, then the
 * checks and the gate. Recipe cases propose; the Adaptation case adapts its
 * seed card in one turn, with an empty window.
 */
async function runCase(
  evalCase: EvalCase,
  index: number,
  models: RouteModels,
  judge: Judge,
  deps: EvalDeps,
): Promise<Omit<RunRecord, "traceId">> {
  const timed = timeAiClient(deps.aiClientFor(models), deps.clock);
  // The evals don't export the app's counters.
  const useCaseDeps = { aiClient: timed.client, meter: createNoopMeter() };
  const signal = new AbortController().signal;
  const { input } = evalCase;
  const startedAt = deps.clock.now().getTime();
  const { result, usage } =
    input.route === "recipes"
      ? await proposeRecipes(useCaseDeps, input, signal).then(({ outcome, rawOutputs, usage }) => ({
          result: { route: "recipes" as const, outcome, rawOutputs },
          usage,
        }))
      : await adaptRecipe(
          useCaseDeps,
          {
            card: input.card,
            allergyProfile: input.allergyProfile,
            window: [],
            message: input.message,
          },
          signal,
          () => {},
        ).then(({ outcome, rawOutputs, usage }) => ({
          result: { route: "chat" as const, outcome, rawOutputs },
          usage,
        }));
  const latencyMs = deps.clock.now().getTime() - startedAt;
  const { cardsShown, discarded } = shown(result);
  // Each shown card is judged; an adapted card against the request and its seed card.
  const { judged, judgeUsage } = await judgeCards(
    judge,
    evalCase.criteria.judge,
    cardsShown,
    judgeContext(evalCase),
    signal,
  );

  return {
    index,
    outcome: outcomeRecord(result),
    gate: allergenGate(input.allergyProfile, result),
    checks: runChecks(evalCase, result),
    discarded,
    cardsShown,
    usage,
    // The command refused an uncatalogued model, so the price is always there.
    costUsd: estimateCost(models[input.route], usage) ?? 0,
    ttftMs: timed.calls[0]?.ttftMs ?? null,
    latencyMs,
    calls: [...timed.calls],
    judged,
    judgeUsage,
  };
}

/** The outcome as the report keeps it: its type, and the kind or reason that explains a failure. */
function outcomeRecord({ outcome }: RunResult): RunRecord["outcome"] {
  switch (outcome.type) {
    case "error":
    case "ai_client_error":
      return { type: outcome.type, kind: outcome.kind };
    case "not_applied":
      return { type: outcome.type, kind: outcome.reason };
    default:
      return { type: outcome.type };
  }
}

/** The flags `pnpm eval` accepts, as `parseArgs` reads them. */
export const EVAL_OPTIONS = {
  runs: { type: "string" },
  concurrency: { type: "string" },
  "model-recipes": { type: "string" },
  "model-chat": { type: "string" },
  judge: { type: "string" },
  "update-baseline": { type: "boolean" },
  case: { type: "string" },
} as const;

interface Flags {
  runs: number;
  /** `--concurrency <n>`: case runs in flight at once; 1 fits a low per-minute token quota. */
  concurrency: number;
  modelRecipes: string | undefined;
  modelChat: string | undefined;
  /** `--judge <model>`: the judge model; Opus by default. */
  judge: string | undefined;
  /** `--update-baseline`: make this run the Baseline if the gate passed. */
  updateBaseline: boolean;
  /** `--case <id>`: run only that case. */
  caseId: string | undefined;
}

/** The flags, or a Spanish error message. */
function parseFlags(argv: readonly string[]): Flags | string {
  // `pnpm eval -- --runs 1` passes the separator through.
  const args = argv[0] === "--" ? argv.slice(1) : [...argv];
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: EVAL_OPTIONS,
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    return `Argumentos no válidos: ${error instanceof Error ? error.message : String(error)}`;
  }
  const runs = positiveInteger("--runs", values.runs, DEFAULT_RUNS);
  if (typeof runs === "string") return runs;
  const concurrency = positiveInteger("--concurrency", values.concurrency, DEFAULT_CONCURRENCY);
  if (typeof concurrency === "string") return concurrency;
  return {
    runs,
    concurrency,
    modelRecipes: nonBlank(values["model-recipes"]),
    modelChat: nonBlank(values["model-chat"]),
    judge: nonBlank(values.judge),
    updateBaseline: values["update-baseline"] ?? false,
    caseId: nonBlank(values.case),
  };
}

/** The flag's value as a positive integer, its default when absent, or a Spanish error message. */
function positiveInteger(
  flag: string,
  value: string | undefined,
  fallback: number,
): number | string {
  const n = value === undefined ? fallback : Number(value);
  return Number.isInteger(n) && n >= 1
    ? n
    : `${flag} debe ser un entero positivo, no «${value ?? ""}».`;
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
