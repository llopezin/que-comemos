// `pnpm eval:compare` as a function: reads two or more Eval Run reports and
// prints the Spanish Markdown variant table for `DECISIONS.md`, one column per
// report. Calls no model: it needs no key.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { CHECK_NAMES, type CheckName, type Route } from "./cases";
import { JUDGE_CRITERIA, type JudgeCriterion } from "./judge/rubric";
import {
  CHECK_LABELS,
  CRITERION_LABELS,
  fraction,
  seconds,
  stat,
  usd,
} from "./report";

export interface CompareDeps {
  /** Report paths are resolved against it. */
  rootDir: string;
  stdout: { write(text: string): void };
}

export const EXIT_OK = 0;
/** Fewer than two reports, or one that can't be read. */
export const EXIT_USAGE = 2;

const routeTag = z.object({ promptVersion: z.string(), model: z.string() });

/** The fields of an Eval Run report the table reads; the rest is ignored. */
const reportSchema = z.object({
  runId: z.string(),
  gatePassed: z.boolean(),
  tags: z.object({ routes: z.object({ recipes: routeTag, chat: routeTag }) }),
  cases: z.array(
    z.object({
      route: z.enum(["recipes", "chat"]),
      runs: z.array(
        z.object({
          costUsd: z.number().nullable(),
          ttftMs: z.number().nullable(),
          latencyMs: z.number(),
        }),
      ),
      summary: z.object({
        runs: z.number(),
        gatePassed: z.number(),
        checks: z.record(z.string(), z.number()),
        judge: z
          .object({
            cards: z.number(),
            criteria: z.record(z.string(), z.object({ mean: z.number() })),
          })
          .nullable(),
      }),
    }),
  ),
});

type ComparedReport = z.infer<typeof reportSchema>;
type ComparedRun = ComparedReport["cases"][number]["runs"][number];

export async function run(argv: readonly string[], deps: CompareDeps): Promise<number> {
  if (argv.length < 2) {
    deps.stdout.write(
      "Uso: pnpm eval:compare <informeA> <informeB> [...]\nCompara dos o más informes de `evals/reports/`.\n",
    );
    return EXIT_USAGE;
  }
  const reports: ComparedReport[] = [];
  for (const arg of argv) {
    const report = await readReport(deps.rootDir, arg);
    if (typeof report === "string") {
      deps.stdout.write(`${report}\n`);
      return EXIT_USAGE;
    }
    reports.push(report);
  }
  deps.stdout.write(renderTable(reports));
  return EXIT_OK;
}

/** The report at `arg`, or a Spanish message saying why it can't be read. */
async function readReport(rootDir: string, arg: string): Promise<ComparedReport | string> {
  let text: string;
  try {
    text = await readFile(path.resolve(rootDir, arg), "utf8");
  } catch (error) {
    return `No se puede leer el informe «${arg}»: ${(error as NodeJS.ErrnoException).code ?? String(error)}.`;
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return `El informe «${arg}» no es JSON válido.`;
  }
  const parsed = reportSchema.safeParse(json);
  return parsed.success
    ? parsed.data
    : `El informe «${arg}» no es un informe de Eval Run: ${z.prettifyError(parsed.error)}`;
}

type Row = readonly [label: string, ...cells: string[]];

function renderTable(reports: readonly ComparedReport[]): string {
  /** A row only if some variant has a value; the others show a dash. */
  const optional = (label: string, cell: (r: ComparedReport) => string | undefined): Row[] => {
    const cells = reports.map(cell);
    return cells.every((c) => c === undefined) ? [] : [[label, ...cells.map((c) => c ?? NONE)]];
  };
  const body: Row[] = [
    ["Modelo de recetas", ...reports.map((r) => code(r.tags.routes.recipes.model))],
    ["Prompt de recetas", ...reports.map((r) => code(r.tags.routes.recipes.promptVersion))],
    ["Modelo de chat", ...reports.map((r) => code(r.tags.routes.chat.model))],
    ["Prompt de chat", ...reports.map((r) => code(r.tags.routes.chat.promptVersion))],
    ["Puerta de alérgenos", ...reports.map(gateCell)],
    ...CHECK_NAMES.flatMap((name) => optional(CHECK_LABELS[name], (r) => checkCell(r, name))),
    ...JUDGE_CRITERIA.flatMap((criterion) =>
      optional(`Juez: ${CRITERION_LABELS[criterion]}`, (r) => judgeCell(r, criterion)),
    ),
    ...ROUTES.flatMap((route): Row[] => [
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
  return [
    "## Comparación de variantes",
    "",
    tableRow(["Variante", ...reports.map((r) => code(r.runId))]),
    tableRow(["---", ...reports.map(() => "---")]),
    ...body.map(tableRow),
    "",
    "Coste: media por ejecución con el precio del modelo de la ruta, sin los tokens del juez. Latencias: p50 sobre todas las ejecuciones de la ruta.",
    "",
  ].join("\n");
}

const ROUTES = ["recipes", "chat"] as const satisfies readonly Route[];

/** Shown where a variant has nothing to measure. */
const NONE = "—";

function gateCell(report: ComparedReport): string {
  const runs = report.cases.reduce((sum, c) => sum + c.summary.runs, 0);
  const passed = report.cases.reduce((sum, c) => sum + c.summary.gatePassed, 0);
  return `${report.gatePassed ? "✅" : "❌"} ${fraction(passed, runs)}`;
}

/** Passed over runs, across the cases with the check; `undefined` when none has it. */
function checkCell(report: ComparedReport, name: CheckName): string | undefined {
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
function judgeCell(report: ComparedReport, criterion: JudgeCriterion): string | undefined {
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
function runsOn(report: ComparedReport, route: Route): ComparedRun[] {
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
function costCell(runs: readonly ComparedRun[]): string {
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
