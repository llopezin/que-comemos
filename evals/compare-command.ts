// `pnpm eval:compare` as a function: reads two or more Eval Run reports and
// prints the Spanish Markdown variant table for `DECISIONS.md`, one column per
// report. Calls no model: it needs no key.
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Report } from "./report";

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
  ];
  const [header, ...body] = rows;
  const lines = [
    tableRow(header),
    tableRow(["---", ...reports.map(() => "---")]),
    ...body.map(tableRow),
  ];
  return `${lines.join("\n")}\n`;
}

function tableRow(cells: readonly string[]): string {
  return `| ${cells.join(" | ")} |`;
}

function code(text: string): string {
  return `\`${text}\``;
}
