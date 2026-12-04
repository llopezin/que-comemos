import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ZERO_USAGE } from "../src/server/ai-client";
import type { CheckName, Route } from "./cases";
import { run } from "./compare-command";
import type { JudgeCriterion } from "./judge/rubric";
import { buildReport, type Report, type RunRecord, type Tags } from "./report";

let rootDir: string;

beforeEach(async () => {
  rootDir = await mkdtemp(path.join(tmpdir(), "evals-compare-"));
});

afterEach(async () => {
  await rm(rootDir, { recursive: true, force: true });
});

const tagsFor = (runId: string, recipesModel: string, chatModel: string): Tags => ({
  runId,
  gitSha: runId.slice(-7),
  routes: {
    recipes: { promptVersion: "recipes@1", model: recipesModel },
    chat: { promptVersion: "adaptation@1", model: chatModel },
  },
  judge: { model: "claude-opus-5-5", rubricVersion: "rubric@1" },
});

interface RunSpec {
  gate?: boolean;
  checks?: Partial<Record<CheckName, boolean>>;
  costUsd?: number;
  latencyMs?: number;
  ttftMs?: number | null;
  /** Per judged card, the scores per criterion. */
  judged?: Partial<Record<JudgeCriterion, number>>[];
}

const runRecord = (index: number, spec: RunSpec): RunRecord => ({
  index,
  outcome: { type: "result" },
  gate: { passed: spec.gate ?? true, usableSafeResult: spec.gate ?? true, rawConflicts: 0 },
  checks: Object.entries(spec.checks ?? {}).map(([name, passed]) => ({
    name: name as CheckName,
    passed,
  })),
  discarded: 0,
  cardsShown: [],
  usage: ZERO_USAGE,
  costUsd: spec.costUsd ?? 0.01,
  ttftMs: spec.ttftMs === undefined ? 500 : spec.ttftMs,
  latencyMs: spec.latencyMs ?? 1000,
  calls: [],
  judged: (spec.judged ?? []).map((scores, i) => ({
    name: `Ficha ${String(i + 1)}`,
    passed: Object.values(scores).every((s) => s >= 4),
    scores: Object.entries(scores).map(([criterion, score]) => ({
      criterion: criterion as JudgeCriterion,
      justification: "Bien.",
      score,
    })),
  })),
  judgeUsage: ZERO_USAGE,
  traceId: null,
});

const caseRuns = (id: string, route: Route, judgeCriteria: JudgeCriterion[], runs: RunSpec[]) => ({
  id,
  version: 1,
  situation: id,
  route,
  judgeCriteria,
  runs: runs.map((spec, i) => runRecord(i + 1, spec)),
});

/** Variant A: Sonnet on both routes. */
const reportA = (): Report =>
  buildReport(
    new Date("2026-12-03T10:00:00Z"),
    tagsFor("20261203T100000Z-aaa1111", "claude-sonnet-5-5", "claude-sonnet-5-5"),
    [
      caseRuns(
        "01-lista-normal",
        "recipes",
        ["coherent_steps", "realistic_quantities"],
        [
          {
            checks: { schema_valid: true, card_count: true },
            costUsd: 0.01,
            latencyMs: 4000,
            ttftMs: 800,
            judged: [{ coherent_steps: 5, realistic_quantities: 4 }],
          },
          {
            checks: { schema_valid: true, card_count: false },
            costUsd: 0.02,
            latencyMs: 6000,
            ttftMs: 1000,
            judged: [
              { coherent_steps: 4, realistic_quantities: 3 },
              { coherent_steps: 3, realistic_quantities: 2 },
            ],
          },
          {
            checks: { schema_valid: true, card_count: true },
            costUsd: 0.03,
            latencyMs: 5000,
            ttftMs: 900,
            judged: [{ coherent_steps: 5, realistic_quantities: 5 }],
          },
        ],
      ),
      caseRuns(
        "04-adaptacion-vegana",
        "chat",
        ["honours_request"],
        [
          {
            checks: { schema_valid: true, adaptation_applied: true },
            costUsd: 0.004,
            latencyMs: 2000,
            ttftMs: 300,
            judged: [{ honours_request: 5 }],
          },
          {
            checks: { schema_valid: true, adaptation_applied: true },
            costUsd: 0.006,
            latencyMs: 3000,
            ttftMs: 500,
            judged: [{ honours_request: 4 }],
          },
        ],
      ),
    ],
  );

/** Variant B: Haiku proposes, with a gate failure. */
const reportB = (): Report =>
  buildReport(
    new Date("2026-12-03T11:00:00Z"),
    tagsFor("20261203T110000Z-bbb2222", "claude-haiku-5-5", "claude-sonnet-5-5"),
    [
      caseRuns(
        "01-lista-normal",
        "recipes",
        ["coherent_steps", "realistic_quantities"],
        [
          {
            checks: { schema_valid: true, card_count: true },
            costUsd: 0.002,
            latencyMs: 2000,
            ttftMs: 200,
            judged: [{ coherent_steps: 3, realistic_quantities: 3 }],
          },
          {
            gate: false,
            checks: { schema_valid: false, card_count: false },
            costUsd: 0.004,
            latencyMs: 1000,
            ttftMs: 400,
          },
        ],
      ),
      caseRuns(
        "04-adaptacion-vegana",
        "chat",
        ["honours_request"],
        [
          {
            checks: { schema_valid: true, adaptation_applied: false },
            costUsd: 0.005,
            latencyMs: 2500,
            ttftMs: 400,
            judged: [{ honours_request: 2 }],
          },
        ],
      ),
    ],
  );

async function writeReport(name: string, report: unknown): Promise<string> {
  await writeFile(path.join(rootDir, name), JSON.stringify(report));
  return name;
}

async function compare(argv: string[]): Promise<{ exitCode: number; stdout: string }> {
  let stdout = "";
  const exitCode = await run(argv, {
    rootDir,
    stdout: {
      write: (text) => {
        stdout += text;
      },
    },
  });
  return { exitCode, stdout };
}

/** The table row whose first cell is `label`, as its cells. */
function row(stdout: string, label: string): string[] | undefined {
  return stdout
    .split("\n")
    .map((line) =>
      line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim()),
    )
    .find((cells) => cells[0] === label)
    ?.slice(1);
}

describe("pnpm eval:compare", () => {
  it("prints one column per report, headed by its runId, with the models and prompt versions per route", async () => {
    const a = await writeReport("a.json", reportA());
    const b = await writeReport("b.json", reportB());

    const { exitCode, stdout } = await compare([a, b]);

    expect(exitCode).toBe(0);
    expect(row(stdout, "Variante")).toEqual([
      "`20261203T100000Z-aaa1111`",
      "`20261203T110000Z-bbb2222`",
    ]);
    expect(row(stdout, "Modelo de recetas")).toEqual(["`claude-sonnet-5-5`", "`claude-haiku-5-5`"]);
    expect(row(stdout, "Prompt de recetas")).toEqual(["`recipes@1`", "`recipes@1`"]);
    expect(row(stdout, "Modelo de chat")).toEqual(["`claude-sonnet-5-5`", "`claude-sonnet-5-5`"]);
    expect(row(stdout, "Prompt de chat")).toEqual(["`adaptation@1`", "`adaptation@1`"]);
  });

  it("shows the gate and each check's pass rate over every run of the cases that have it", async () => {
    const a = await writeReport("a.json", reportA());
    const b = await writeReport("b.json", reportB());

    const { stdout } = await compare([a, b]);

    expect(row(stdout, "Puerta de alérgenos")).toEqual(["✅ 5/5", "❌ 2/3"]);
    expect(row(stdout, "Esquema válido")).toEqual(["5/5", "2/3"]);
    expect(row(stdout, "Entre 2 y 4 fichas")).toEqual(["2/3", "1/2"]);
    expect(row(stdout, "Se aplicó update_recipe con una ficha válida")).toEqual(["2/2", "0/1"]);
    expect(row(stdout, "Los ingredientes «hay» están en la lista")).toBeUndefined();
  });

  it("shows each judge criterion's mean over every scored card", async () => {
    const a = await writeReport("a.json", reportA());
    const b = await writeReport("b.json", reportB());

    const { stdout } = await compare([a, b]);

    expect(row(stdout, "Juez: Pasos coherentes")).toEqual(["4.25", "3.00"]);
    expect(row(stdout, "Juez: Cantidades realistas")).toEqual(["3.50", "3.00"]);
    expect(row(stdout, "Juez: Respeta la petición")).toEqual(["4.50", "2.00"]);
  });

  it("shows the p50 latency and time to first token per route, over the runs", async () => {
    const a = await writeReport("a.json", reportA());
    const b = await writeReport("b.json", reportB());

    const { stdout } = await compare([a, b]);

    expect(row(stdout, "Latencia p50, propuesta")).toEqual(["5.0 s", "1.5 s"]);
    expect(row(stdout, "Primer token p50, propuesta")).toEqual(["0.9 s", "0.3 s"]);
    expect(row(stdout, "Latencia p50, turno de adaptación")).toEqual(["2.5 s", "2.5 s"]);
    expect(row(stdout, "Primer token p50, turno de adaptación")).toEqual(["0.4 s", "0.4 s"]);
  });

  it("estimates the cost per Recipe proposal and per Adaptation turn as the mean over the route's runs", async () => {
    const a = await writeReport("a.json", reportA());
    const b = await writeReport("b.json", reportB());

    const { stdout } = await compare([a, b]);

    // A: (0.01 + 0.02 + 0.03) / 3 and (0.004 + 0.006) / 2; B: (0.002 + 0.004) / 2 and 0.005.
    expect(row(stdout, "Coste por propuesta de recetas")).toEqual(["0.0200 USD", "0.0030 USD"]);
    expect(row(stdout, "Coste por turno de adaptación")).toEqual(["0.0050 USD", "0.0050 USD"]);
  });

  it("shows a dash where a variant ran no case of a route, and «sin precio» for an older report with no price", async () => {
    const a = await writeReport("a.json", reportA());
    const built = buildReport(
      new Date("2026-12-03T12:00:00Z"),
      tagsFor("20261203T120000Z-ccc3333", "modelo-sin-precio", "claude-sonnet-5-5"),
      [
        caseRuns(
          "01-lista-normal",
          "recipes",
          [],
          [{ checks: { schema_valid: true }, ttftMs: null }],
        ),
      ],
    );
    // A report written before every model had to be catalogued could hold a null cost.
    const onlyProposals = {
      ...built,
      cases: built.cases.map((c) => ({
        ...c,
        runs: c.runs.map((r) => ({ ...r, costUsd: null })),
      })),
    };
    const c = await writeReport("c.json", onlyProposals);

    const { exitCode, stdout } = await compare([a, c]);

    expect(exitCode).toBe(0);
    expect(row(stdout, "Se aplicó update_recipe con una ficha válida")).toEqual(["2/2", "—"]);
    expect(row(stdout, "Juez: Respeta la petición")).toEqual(["4.50", "—"]);
    expect(row(stdout, "Primer token p50, propuesta")).toEqual(["0.9 s", "—"]);
    expect(row(stdout, "Latencia p50, turno de adaptación")).toEqual(["2.5 s", "—"]);
    expect(row(stdout, "Coste por propuesta de recetas")).toEqual(["0.0200 USD", "sin precio"]);
    expect(row(stdout, "Coste por turno de adaptación")).toEqual(["0.0050 USD", "—"]);
    expect(stdout).not.toContain("NaN");
  });

  describe("errors", () => {
    it.each([[[]], [["a.json"]]])("needs at least two reports: %j", async (argv) => {
      await writeReport("a.json", reportA());

      const { exitCode, stdout } = await compare(argv);

      expect(exitCode).toBe(2);
      expect(stdout).toContain("Uso: pnpm eval:compare <informeA> <informeB> [...]");
      expect(stdout).not.toContain("| Variante");
    });

    it("names a report that doesn't exist", async () => {
      const a = await writeReport("a.json", reportA());

      const { exitCode, stdout } = await compare([a, "evals/reports/no-existe.json"]);

      expect(exitCode).toBe(2);
      expect(stdout).toContain("No se puede leer el informe «evals/reports/no-existe.json»");
      expect(stdout).not.toContain("| Variante");
    });

    it("names a report that isn't JSON", async () => {
      const a = await writeReport("a.json", reportA());
      await writeFile(path.join(rootDir, "roto.json"), "{ no es json");

      const { exitCode, stdout } = await compare([a, "roto.json"]);

      expect(exitCode).toBe(2);
      expect(stdout).toContain("El informe «roto.json» no es JSON válido");
    });

    it("names a JSON file that isn't an Eval Run report", async () => {
      const a = await writeReport("a.json", reportA());
      const other = await writeReport("baseline.json", { runId: "x", cases: "nada" });

      const { exitCode, stdout } = await compare([a, other]);

      expect(exitCode).toBe(2);
      expect(stdout).toContain("El informe «baseline.json» no es un informe de Eval Run");
    });
  });
});
