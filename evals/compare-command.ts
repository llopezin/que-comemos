// `pnpm eval:compare` as a function: reads two or more Eval Run reports and
// prints the Spanish Markdown variant table for `DECISIONS.md`, one column per
// report. Calls no model: it needs no key.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { CHECK_NAMES, type CheckName, type Route } from "./cases";
import { JUDGE_CRITERIA, type JudgeCriterion } from "./judge/rubric";
import {
  CHECK_LABELS,
  CRITERION_LABELS,
  fraction,
  seconds,
  stat,
  usd,
  type Report,
  type RunRecord,
} from "./report";

export interface CompareDeps {
  /** Report paths are resolved against it. */
  rootDir: string;
  stdout: { write(text: string): void };
}

export const EXIT_OK = 0;

export async function run(argv: readonly string[], deps: CompareDeps): Promise<number> {
  const reports: Report[] = [];
  for (const arg of argv) {
    const text = await readFile(path.resolve(deps.rootDir, arg), "utf8");
    reports.push(JSON.parse(text) as Report);
  }
  deps.stdout.write(renderTable(reports));
  return EXIT_OK;
}

function renderTable(reports: readonly Report[]): string {
  const rows: [string, ...string[]][] = [
    ["Variante", ...reports.map((r) => code(r.runId))],
    ["Modelo de recetas", ...reports.map((r) => code(r.tags.routes.recipes.model))],
    ["Prompt de recetas", ...reports.map((r) => code(r.tags.routes.recipes.promptVersion))],
    ["Modelo de chat", ...reports.map((r) => code(r.tags.routes.chat.model))],
    ["Prompt de chat", ...reports.map((r) => code(r.tags.routes.chat.promptVersion))],
    ["Puerta de alérgenos", ...reports.map(gateCell)],
    ...CHECK_NAMES.flatMap((name): [string, ...string[]][] => {
      const cells = reports.map((r) => checkCell(r, name));
      return cells.every((cell) => cell === undefined)
        ? []
        : [[CHECK_LABELS[name], ...cells.map((cell) => cell ?? NONE)]];
    }),
    ...JUDGE_CRITERIA.flatMap((criterion): [string, ...string[]][] => {
      const cells = reports.map((r) => judgeCell(r, criterion));
      return cells.every((cell) => cell === undefined)
        ? []
        : [[`Juez: ${CRITERION_LABELS[criterion]}`, ...cells.map((cell) => cell ?? NONE)]];
    }),
    ...(["recipes", "chat"] as const).flatMap((route): [string, ...string[]][] => [
      [
        `Latencia p50, ${ROUTE_UNITS[route]}`,
        ...reports.map((r) => p50Cell(runsOn(r, route).map((run) => run.latencyMs))),
      ],
      [
        `Primer token p50, ${ROUTE_UNITS[route]}`,
        ...reports.map((r) =>
          p50Cell(runsOn(r, route).flatMap((run) => (run.ttftMs === null ? [] : [run.ttftMs]))),
        ),
      ],
    ]),
    ["Coste por propuesta de recetas", ...reports.map((r) => costCell(runsOn(r, "recipes")))],
    ["Coste por turno de adaptación", ...reports.map((r) => costCell(runsOn(r, "chat")))],
  ];
  const [header, ...body] = rows;
  const lines = [
    tableRow(header),
    tableRow(["---", ...reports.map(() => "---")]),
    ...body.map(tableRow),
  ];
  return `${lines.join("\n")}\n`;
}

/** Shown where a variant has nothing to measure. */
const NONE = "—";

function gateCell(report: Report): string {
  const runs = report.cases.reduce((sum, c) => sum + c.summary.runs, 0);
  const passed = report.cases.reduce((sum, c) => sum + c.summary.gatePassed, 0);
  return `${report.gatePassed ? "✅" : "❌"} ${fraction(passed, runs)}`;
}

/** Passed over runs, across the cases with the check; `undefined` when none has it. */
function checkCell(report: Report, name: CheckName): string | undefined {
  const cases = report.cases.filter((c) => c.summary.checks[name] !== undefined);
  if (cases.length === 0) return undefined;
  const passed = cases.reduce((sum, c) => sum + (c.summary.checks[name] ?? 0), 0);
  const runs = cases.reduce((sum, c) => sum + c.summary.runs, 0);
  return fraction(passed, runs);
}

/**
 * The criterion's mean over every scored card: each case's mean weighted by
 * its scored cards. `undefined` when no card was scored on it.
 */
function judgeCell(report: Report, criterion: JudgeCriterion): string | undefined {
  let total = 0;
  let cards = 0;
  for (const { summary } of report.cases) {
    const scored = summary.judge?.criteria[criterion];
    if (summary.judge === null || scored === undefined) continue;
    total += scored.mean * summary.judge.cards;
    cards += summary.judge.cards;
  }
  return cards === 0 ? undefined : (total / cards).toFixed(2);
}

/** What one run on the route is: one Recipe proposal, or one Adaptation turn. */
const ROUTE_UNITS: Readonly<Record<Route, string>> = {
  recipes: "propuesta",
  chat: "turno de adaptación",
};

/** Every run of the report's cases on `route`. */
function runsOn(report: Report, route: Route): RunRecord[] {
  return report.cases.filter((c) => c.route === route).flatMap((c) => c.runs);
}

/** The p50 over the runs themselves, not over the per-case p50s. */
function p50Cell(values: readonly number[]): string {
  const s = stat(values);
  return s === null ? NONE : seconds(s.p50);
}

/**
 * The mean app cost of a run on the route, failed runs included, the judge's
 * tokens left out. "sin precio" when no run is priced.
 */
function costCell(runs: readonly RunRecord[]): string {
  if (runs.length === 0) return NONE;
  const s = stat(runs.flatMap((run) => (run.costUsd === null ? [] : [run.costUsd])));
  return s === null ? "sin precio" : usd(s.mean);
}

function tableRow(cells: readonly string[]): string {
  return `| ${cells.join(" | ")} |`;
}

function code(text: string): string {
  return `\`${text}\``;
}
