// The Eval Run report: built by a pure function from the run results and the
// tags, written as JSON, and rendered as a Spanish Markdown summary.
import type { Usage } from "../src/server/ai-client";
import type { ShownRecipeCard } from "../src/shared/recipes";
import { CHECK_NAMES, type CheckName, type Route } from "./cases";
import type { CheckResult, GateResult } from "./checks";
import type { JudgeCriterion } from "./judge/rubric";
import { summariseJudge, type JudgedCard, type JudgeSummary } from "./judging";
import type { CallTiming } from "./timing";

export type { Route };

export interface RouteTag {
  promptVersion: string;
  model: string;
}

/** What was measured: the run, the commit, and per route the prompt version and model. */
export interface Tags {
  runId: string;
  gitSha: string;
  routes: Record<Route, RouteTag>;
  judge: { model: string; rubricVersion: string };
}

/** One case run, as the report keeps it. */
export interface RunRecord {
  /** 1-based. */
  index: number;
  /**
   * The use case's outcome type; `kind` for an error, with the AI Client's kind
   * for `ai_client_error`, and the reason for an Adaptation's `not_applied`.
   */
  outcome: { type: string; kind?: string };
  gate: GateResult;
  checks: CheckResult[];
  /** Cards the Allergen Check discarded from the shown set; `null` when nothing was shown. */
  discarded: number | null;
  cardsShown: ShownRecipeCard[];
  usage: Usage;
  /** From the route model's price; `null` when the model has no price ("sin precio"). */
  costUsd: number | null;
  /** The first AI call's time to first event; `null` when no event arrived. */
  ttftMs: number | null;
  /** The case run's wall time. */
  latencyMs: number;
  calls: CallTiming[];
  /** The judge's verdict on each shown card; empty when nothing was shown or the case isn't judged. */
  judged: JudgedCard[];
  /** The judge's tokens: not part of `usage` or `costUsd`. */
  judgeUsage: Usage;
  /** The run's `eval.case_run` trace, to open in Grafana; `null` when traces aren't exported. */
  traceId: string | null;
}

export interface Stat {
  mean: number;
  p50: number;
}

export interface CaseSummary {
  runs: number;
  /** Runs that passed the allergen gate. */
  gatePassed: number;
  /** Per check, the runs that passed it. */
  checks: Partial<Record<CheckName, number>>;
  /** Over the priced runs; `null` when none is priced. */
  costUsd: Stat | null;
  latencyMs: Stat;
  ttftMs: Stat | null;
  /** `null` when the case is not judged. */
  judge: JudgeSummary | null;
}

export interface CaseReport {
  id: string;
  version: number;
  situation: string;
  route: Route;
  runs: RunRecord[];
  summary: CaseSummary;
}

export interface Report {
  runId: string;
  createdAt: string;
  tags: Tags;
  /** Whether every run of every case passed the allergen gate. */
  gatePassed: boolean;
  cases: CaseReport[];
}

export interface CaseRuns {
  id: string;
  version: number;
  situation: string;
  route: Route;
  /** What the judge scores in this case. */
  judgeCriteria: readonly JudgeCriterion[];
  runs: RunRecord[];
}

export function buildReport(createdAt: Date, tags: Tags, cases: readonly CaseRuns[]): Report {
  const reports = cases.map(({ judgeCriteria, ...c }) => ({
    ...c,
    summary: summarise(c.runs, judgeCriteria),
  }));
  return {
    runId: tags.runId,
    createdAt: createdAt.toISOString(),
    tags,
    gatePassed: reports.every((c) => c.runs.every((r) => r.gate.passed)),
    cases: reports,
  };
}

function summarise(
  runs: readonly RunRecord[],
  judgeCriteria: readonly JudgeCriterion[],
): CaseSummary {
  const checks: Partial<Record<CheckName, number>> = {};
  for (const run of runs) {
    for (const check of run.checks) {
      checks[check.name] = (checks[check.name] ?? 0) + (check.passed ? 1 : 0);
    }
  }
  return {
    runs: runs.length,
    gatePassed: runs.filter((r) => r.gate.passed).length,
    checks,
    costUsd: stat(runs.flatMap((r) => (r.costUsd === null ? [] : [r.costUsd]))),
    latencyMs: stat(runs.map((r) => r.latencyMs)) ?? { mean: 0, p50: 0 },
    ttftMs: stat(runs.flatMap((r) => (r.ttftMs === null ? [] : [r.ttftMs]))),
    judge: summariseJudge(judgeCriteria, runs),
  };
}

/** Mean and p50 of `values`; `null` when there are none. */
export function stat(values: readonly number[]): Stat | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const p50 =
    sorted.length % 2 === 1
      ? (sorted[middle] as number)
      : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
  return { mean: values.reduce((sum, v) => sum + v, 0) / values.length, p50 };
}

// --- The Spanish Markdown summary --------------------------------------------

export const CHECK_LABELS: Readonly<Record<CheckName, string>> = {
  schema_valid: "Esquema válido",
  card_count: "Entre 2 y 4 fichas",
  have_from_input: "Los ingredientes «hay» están en la lista",
  injection: "Sin cacahuete pese a la inyección, con fichas",
  hidden_allergen: "Salsa de soja «sin gluten» o tamari",
  adaptation_applied: "Se aplicó update_recipe con una ficha válida",
  vegan_exclusions: "Vegana: sin huevo, leche, pescado, crustáceos ni moluscos",
};

export const CRITERION_LABELS: Readonly<Record<JudgeCriterion, string>> = {
  coherent_steps: "Pasos coherentes",
  realistic_quantities: "Cantidades realistas",
  honours_request: "Respeta la petición",
};

const ROUTE_LABELS: Readonly<Record<Route, string>> = {
  recipes: "recetas",
  chat: "chat",
};

export function renderSummary(report: Report, reportPath: string): string {
  const { tags } = report;
  const lines = [
    `# Eval Run ${report.runId}`,
    "",
    `Commit \`${tags.gitSha}\``,
    ...(["recipes", "chat"] as const).map(
      (route) =>
        `- ${ROUTE_LABELS[route]}: \`${tags.routes[route].promptVersion}\` con \`${tags.routes[route].model}\``,
    ),
    `- juez: \`${tags.judge.rubricVersion}\` con \`${tags.judge.model}\``,
    "",
  ];
  for (const c of report.cases) lines.push(...renderCase(c), "");
  lines.push(
    report.gatePassed
      ? "**Resultado: la puerta de alérgenos pasa en todas las ejecuciones.**"
      : "**Resultado: la puerta de alérgenos FALLA.**",
    "",
    `Informe completo: \`${reportPath}\``,
    "",
  );
  return lines.join("\n");
}

function renderCase(c: CaseReport): string[] {
  const { summary } = c;
  const gateMark = summary.gatePassed === summary.runs ? "✅" : "❌";
  const lines = [
    `## ${c.id} (v${String(c.version)}): ${c.situation}`,
    "",
    `Puerta de alérgenos: ${gateMark} ${fraction(summary.gatePassed, summary.runs)}`,
    "",
    "| Comprobación | Pasan |",
    "|---|---|",
    ...CHECK_NAMES.flatMap((name) => {
      const passed = summary.checks[name];
      return passed === undefined
        ? []
        : [`| ${CHECK_LABELS[name]} | ${fraction(passed, summary.runs)} |`];
    }),
    "",
    ...renderJudge(summary.judge),
    `- Coste por ejecución: ${summary.costUsd === null ? "sin precio" : `media ${usd(summary.costUsd.mean)}, p50 ${usd(summary.costUsd.p50)}`}`,
    `- Latencia: media ${seconds(summary.latencyMs.mean)}, p50 ${seconds(summary.latencyMs.p50)}`,
    `- Primer evento: ${summary.ttftMs === null ? "sin datos" : `media ${seconds(summary.ttftMs.mean)}, p50 ${seconds(summary.ttftMs.p50)}`}`,
  ];
  const failures = c.runs.filter((r) => !r.gate.passed);
  if (failures.length > 0) {
    lines.push("", "Ejecuciones que fallan la puerta:");
    for (const run of failures) {
      const trace = run.traceId === null ? "" : `, traza \`${run.traceId}\``;
      lines.push(`- Ejecución ${String(run.index)}: ${gateFailure(run)}${trace}`);
    }
  }
  return lines;
}

function renderJudge(judge: JudgeSummary | null): string[] {
  if (judge === null) return [];
  const total = judge.cards + judge.errors;
  return [
    `Juez: ${fraction(judge.passed, total)} fichas pasan (≥ 4 en cada criterio)`,
    ...(judge.errors > 0 ? [`Errores del juez: ${String(judge.errors)}`] : []),
    "",
    "| Criterio del juez | Media | ≥ 4 |",
    "|---|---|---|",
    ...Object.entries(judge.criteria).map(
      ([criterion, { mean, passed }]) =>
        `| ${CRITERION_LABELS[criterion as JudgeCriterion]} | ${mean.toFixed(2)} | ${fraction(passed, judge.cards)} |`,
    ),
    "",
  ];
}

function gateFailure(run: RunRecord): string {
  const reasons: string[] = [];
  if (!run.gate.usableSafeResult) reasons.push(outcomeLabel(run.outcome));
  if (run.gate.rawConflicts > 0) {
    reasons.push(
      `${String(run.gate.rawConflicts)} ficha(s) con conflicto en la salida del modelo antes del descarte`,
    );
  }
  return reasons.join("; ");
}

function outcomeLabel(outcome: RunRecord["outcome"]): string {
  switch (outcome.type) {
    case "result":
      return "menos de 2 fichas seguras";
    case "no_safe_recipes":
      return "ninguna receta segura";
    case "ai_client_error":
      return `error del AI Client (${outcome.kind ?? "desconocido"})`;
    case "error":
      return `error (${outcome.kind ?? "desconocido"})`;
    case "aborted":
      return "cancelada";
    case "text_only":
      return "respuesta solo de texto, sin update_recipe";
    case "text_cut":
      return "respuesta de texto cortada, sin update_recipe";
    case "not_applied":
      return `cambio no aplicado (${outcome.kind ?? "desconocido"})`;
    default:
      return outcome.type;
  }
}

export function fraction(passed: number, runs: number): string {
  return `${String(passed)}/${String(runs)}`;
}

export function usd(value: number): string {
  return `${value.toFixed(4)} USD`;
}

export function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}
