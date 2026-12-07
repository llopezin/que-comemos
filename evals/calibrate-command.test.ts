// `pnpm eval:calibrate` as a function: the judge, run 3× per hand-labelled
// entry, against the human's scores; and appending a reviewed sample.
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { cards } from "../test/support/scenarios";
import { run, type CalibrateDeps } from "./calibrate-command";
import { JudgeError, type Judge, type JudgeInput, type JudgeResult } from "./judge/judge";
import type { JudgeCriterion } from "./judge/rubric";

let rootDir: string;

beforeEach(async () => {
  rootDir = await mkdtemp(path.join(tmpdir(), "evals-calibrate-"));
});

afterEach(async () => {
  await rm(rootDir, { recursive: true, force: true });
});

type Scores = Partial<Record<JudgeCriterion, number | null>>;

/** A calibration or review entry for a card named `name`. */
function entry(name: string, human: Scores, note: string | null = null) {
  return {
    id: `entrada/${name}`,
    card: { ...cards.tortilla, name },
    context: { ingredientList: "huevos, patatas" },
    human: { scores: human, note },
  };
}

async function writeYaml(relative: string, data: unknown): Promise<void> {
  const file = path.join(rootDir, relative);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, stringify(data));
}

/** Per card name, the judge's three replies (one score per criterion each), or an error to throw. */
type Replies = Record<string, (Scores | JudgeError)[]>;

function harness(replies: Replies = {}, env: Record<string, string> = { ANTHROPIC_API_KEY: "k" }) {
  const calls: JudgeInput[] = [];
  const judgeModels: string[] = [];
  const asked = new Map<string, number>();
  const judgeFor = (model: string): Judge => {
    judgeModels.push(model);
    return { model, judge };
  };
  const judge: Judge["judge"] = (input): Promise<JudgeResult> => {
    calls.push(input);
    const n = asked.get(input.card.name) ?? 0;
    asked.set(input.card.name, n + 1);
    const reply = replies[input.card.name]?.[n] ?? {};
    if (reply instanceof JudgeError) return Promise.reject(reply);
    return Promise.resolve({
      scores: input.criteria.map((criterion) => ({
        criterion,
        justification: "Porque sí.",
        score: reply[criterion] ?? 5,
      })),
      usage: {
        inputTokens: 1,
        outputTokens: 1,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
      },
    });
  };
  let out = "";
  const deps: CalibrateDeps = {
    judgeFor,
    rootDir,
    stdout: {
      write: (text) => {
        out += text;
      },
    },
    env,
  };
  return { deps, calls, judgeModels, stdout: () => out };
}

/** `n` entries a 5-scoring judge agrees with, plus `disagreeing` it doesn't (human 2 vs judge 5). */
async function calibrationSet(agreeing: number, disagreeing: number): Promise<void> {
  const entries = [
    ...Array.from({ length: agreeing }, (_, i) =>
      entry(`Bien ${String(i + 1)}`, { coherent_steps: 5 }),
    ),
    ...Array.from({ length: disagreeing }, (_, i) =>
      entry(`Mal ${String(i + 1)}`, { coherent_steps: 2 }),
    ),
  ];
  await writeYaml("evals/calibration/set.yaml", { entries });
}

describe("pnpm eval:calibrate", () => {
  it("says clearly that the calibration set is empty, and calls no judge", async () => {
    const h = harness({}, {});

    expect(await run([], h.deps)).toBe(0);

    expect(h.stdout()).toContain("El conjunto de calibración está vacío");
    expect(h.calls).toEqual([]);
  });

  it("treats a calibration folder with no entries as empty", async () => {
    await writeYaml("evals/calibration/vacio.yaml", { entries: [] });
    const h = harness();

    expect(await run([], h.deps)).toBe(0);

    expect(h.stdout()).toContain("El conjunto de calibración está vacío");
  });

  it("runs the judge 3× per entry on the human's criteria, with the entry's card and context", async () => {
    await writeYaml("evals/calibration/set.yaml", {
      entries: [entry("Tortilla", { coherent_steps: 5, realistic_quantities: 4 })],
    });
    const h = harness();

    expect(await run([], h.deps)).toBe(0);

    expect(h.calls).toHaveLength(3);
    expect(h.calls[0]).toEqual({
      criteria: ["coherent_steps", "realistic_quantities"],
      card: { ...cards.tortilla, name: "Tortilla" },
      context: { ingredientList: "huevos, patatas" },
    });
  });

  it("runs an entry's 3 judge calls at once by default, and one at a time with --concurrency 1", async () => {
    await writeYaml("evals/calibration/set.yaml", {
      entries: [entry("Tortilla", { coherent_steps: 5 })],
    });
    async function mostInFlight(argv: string[]): Promise<number> {
      const h = harness();
      const inner = h.deps.judgeFor.bind(h.deps);
      let inFlight = 0;
      let most = 0;
      h.deps.judgeFor = (model) => {
        const judge = inner(model);
        return {
          model,
          judge: async (input, signal) => {
            inFlight++;
            most = Math.max(most, inFlight);
            await new Promise((resolve) => setTimeout(resolve, 5));
            inFlight--;
            return judge.judge(input, signal);
          },
        };
      };
      expect(await run(argv, h.deps)).toBe(0);
      expect(h.calls).toHaveLength(3);
      return most;
    }

    expect(await mostInFlight([])).toBe(3);
    expect(await mostInFlight(["--concurrency", "1"])).toBe(1);
  });

  it.each(["0", "1.5", "dos"])("refuses --concurrency %s with a usage error", async (n) => {
    const h = harness();

    expect(await run(["--concurrency", n], h.deps)).toBe(2);

    expect(h.stdout()).toContain(`--concurrency debe ser un entero positivo, no «${n}».`);
    expect(h.calls).toEqual([]);
  });

  it("is calibrated at exactly 90 % of entries agreeing", async () => {
    await calibrationSet(9, 1);
    const h = harness();

    expect(await run([], h.deps)).toBe(0);

    expect(h.stdout()).toContain("Coinciden 9/10 entradas (90 %): el juez está calibrado.");
    expect(h.stdout()).toContain(
      "- entrada/Mal 1: Pasos coherentes: humano 2, juez 5 (5, 5, 5); veredicto: humano no pasa, juez pasa",
    );
  });

  it("is not calibrated just under 90 %, and exits non-zero", async () => {
    await calibrationSet(8, 1);
    const h = harness();

    expect(await run([], h.deps)).toBe(1);

    expect(h.stdout()).toContain("Coinciden 8/9 entradas (88 %): el juez no está calibrado");
  });

  it("agrees within ±1 on every criterion with the same verdict, from the median of the three runs", async () => {
    await writeYaml("evals/calibration/set.yaml", {
      entries: [
        // Median 4 against 5: one point, both pass.
        entry("Uno arriba", { coherent_steps: 5 }),
        // Median 2 against 3: one point, both fail.
        entry("Uno abajo", { coherent_steps: 3 }),
        // Median 3 against 5: two points.
        entry("Dos", { coherent_steps: 5 }),
        // Median 3 against 4: one point, but the human passes it and the judge doesn't.
        entry("Veredicto", { coherent_steps: 4 }),
        // Agrees on one criterion, two points off on the other.
        entry("Mixta", { coherent_steps: 5, realistic_quantities: 2 }),
      ],
    });
    const h = harness({
      "Uno arriba": [{ coherent_steps: 3 }, { coherent_steps: 4 }, { coherent_steps: 5 }],
      "Uno abajo": [{ coherent_steps: 2 }, { coherent_steps: 1 }, { coherent_steps: 5 }],
      Dos: [{ coherent_steps: 3 }, { coherent_steps: 3 }, { coherent_steps: 3 }],
      Veredicto: [{ coherent_steps: 3 }, { coherent_steps: 3 }, { coherent_steps: 3 }],
      Mixta: Array.from({ length: 3 }, () => ({ coherent_steps: 5, realistic_quantities: 4 })),
    });

    expect(await run([], h.deps)).toBe(1);

    const out = h.stdout();
    expect(out).toContain("Coinciden 2/5 entradas (40 %)");
    expect(out).not.toContain("entrada/Uno arriba");
    expect(out).not.toContain("entrada/Uno abajo");
    expect(out).toContain("- entrada/Dos: Pasos coherentes: humano 5, juez 3 (3, 3, 3)");
    expect(out).toContain(
      "- entrada/Veredicto: veredicto: humano pasa, juez no pasa (Pasos coherentes: humano 4, juez 3)",
    );
    expect(out).toContain("- entrada/Mixta: Cantidades realistas: humano 2, juez 4 (4, 4, 4)");
  });

  it("counts an entry the judge fails on as disagreeing, and lists it", async () => {
    await writeYaml("evals/calibration/set.yaml", {
      entries: [entry("Rota", { coherent_steps: 5 })],
    });
    const h = harness({
      Rota: [{}, new JudgeError("invalid_output", "No es JSON."), {}],
    });

    expect(await run([], h.deps)).toBe(1);

    expect(h.stdout()).toContain("Coinciden 0/1 entradas (0 %)");
    expect(h.stdout()).toContain("- entrada/Rota: error del juez (invalid_output: No es JSON.)");
  });

  it("refuses an entry with a blank human score", async () => {
    await writeYaml("evals/calibration/set.yaml", {
      entries: [entry("A medias", { coherent_steps: 5, realistic_quantities: null })],
    });
    const h = harness();

    expect(await run([], h.deps)).toBe(2);

    expect(h.stdout()).toContain("entrada/A medias");
    expect(h.calls).toEqual([]);
  });

  it("refuses to call the judge without ANTHROPIC_API_KEY", async () => {
    await calibrationSet(1, 0);
    const h = harness({}, {});

    expect(await run([], h.deps)).toBe(2);

    expect(h.stdout()).toContain("Falta ANTHROPIC_API_KEY");
    expect(h.calls).toEqual([]);
  });

  it("calibrates Opus by default, and names it", async () => {
    await calibrationSet(1, 0);
    const h = harness();

    expect(await run([], h.deps)).toBe(0);

    expect(h.judgeModels).toEqual(["claude-opus-5-5"]);
    expect(h.stdout()).toContain("con `claude-opus-5-5`");
  });

  it("calibrates the --judge model with only its provider's key", async () => {
    await calibrationSet(1, 0);
    const h = harness({}, { GROQ_API_KEY: "gsk" });

    expect(await run(["--judge", "openai/gpt-oss-120b"], h.deps)).toBe(0);

    expect(h.judgeModels).toEqual(["openai/gpt-oss-120b"]);
    expect(h.calls).toHaveLength(3);
    expect(h.stdout()).toContain("# Calibración del juez `rubric@1` con `openai/gpt-oss-120b`");
  });

  it("asks only for the judge's key, by name", async () => {
    await calibrationSet(1, 0);
    const h = harness({}, { ANTHROPIC_API_KEY: "k" });

    expect(await run(["--judge", "openai/gpt-oss-20b"], h.deps)).toBe(2);

    expect(h.stdout()).toContain("Falta GROQ_API_KEY.");
    expect(h.stdout()).toContain("pnpm eval:calibrate");
    expect(h.calls).toEqual([]);
  });

  it("refuses a catalogued model with no judge as --judge, before any call", async () => {
    await calibrationSet(1, 0);
    const h = harness();

    expect(await run(["--judge", "claude-sonnet-5-5"], h.deps)).toBe(2);

    expect(h.stdout()).toContain("--judge «claude-sonnet-5-5» no tiene juez");
    expect(h.judgeModels).toEqual([]);
    expect(h.calls).toEqual([]);
  });

  it("refuses an uncatalogued --judge with a usage error, before any call", async () => {
    await calibrationSet(1, 0);
    const h = harness();

    expect(await run(["--judge", "gpt-5"], h.deps)).toBe(2);

    expect(h.stdout()).toContain("--judge «gpt-5» no está en el catálogo de modelos");
    expect(h.judgeModels).toEqual([]);
    expect(h.calls).toEqual([]);
  });
});

describe("pnpm eval:calibrate --append", () => {
  const reviewed = (second: number | null) => ({
    runId: "20261203T101500Z-abc1234",
    rubricVersion: "rubric@1",
    entries: [
      {
        ...entry("Revisada 1", { coherent_steps: 4, realistic_quantities: 5 }, "Buena."),
        caseId: "01-lista-normal",
        caseVersion: 1,
        run: 2,
        judge: [{ criterion: "coherent_steps", justification: "Bien.", score: 5 }],
      },
      entry("Revisada 2", { coherent_steps: second }),
    ],
  });

  it("appends a filled-in review file's entries to the calibration set, without calling the judge", async () => {
    await writeYaml("evals/reviews/20261203T101500Z-abc1234.yaml", reviewed(3));
    const h = harness({}, {});

    expect(await run(["--append", "evals/reviews/20261203T101500Z-abc1234.yaml"], h.deps)).toBe(0);

    expect(h.stdout()).toContain(
      "Añadidas 2 entradas al conjunto de calibración: `evals/calibration/20261203T101500Z-abc1234.yaml`",
    );
    expect(h.calls).toEqual([]);
    expect(await readdir(path.join(rootDir, "evals", "calibration"))).toEqual([
      "20261203T101500Z-abc1234.yaml",
    ]);

    // The appended entries now calibrate the judge.
    const next = harness({ "Revisada 2": [{ coherent_steps: 3 }, { coherent_steps: 3 }, {}] });
    expect(await run([], next.deps)).toBe(0);
    expect(next.calls.map((c) => c.card.name)).toEqual([
      "Revisada 1",
      "Revisada 1",
      "Revisada 1",
      "Revisada 2",
      "Revisada 2",
      "Revisada 2",
    ]);
    expect(next.stdout()).toContain("Coinciden 2/2 entradas (100 %)");
  });

  it("refuses a review file with a blank human score, and appends nothing", async () => {
    await writeYaml("evals/reviews/r.yaml", reviewed(null));
    const h = harness();

    expect(await run(["--append", "evals/reviews/r.yaml"], h.deps)).toBe(2);

    expect(h.stdout()).toContain("faltan puntuaciones humanas en entrada/Revisada 2");
    await expect(readdir(path.join(rootDir, "evals", "calibration"))).rejects.toThrow();
  });

  it("refuses to append the same review twice", async () => {
    await writeYaml("evals/reviews/r.yaml", reviewed(3));
    const h = harness();

    expect(await run(["--append", "evals/reviews/r.yaml"], h.deps)).toBe(0);
    const before = await readFile(path.join(rootDir, "evals", "calibration", "r.yaml"), "utf8");
    expect(await run(["--append", "evals/reviews/r.yaml"], h.deps)).toBe(2);

    expect(h.stdout()).toContain("ya está en el conjunto de calibración");
    expect(await readFile(path.join(rootDir, "evals", "calibration", "r.yaml"), "utf8")).toBe(
      before,
    );
  });

  it("refuses an entry id already in the calibration set", async () => {
    await writeYaml("evals/calibration/a-mano.yaml", {
      entries: [entry("Revisada 1", { coherent_steps: 4 })],
    });
    await writeYaml("evals/reviews/r.yaml", reviewed(3));
    const h = harness();

    expect(await run(["--append", "evals/reviews/r.yaml"], h.deps)).toBe(2);

    expect(h.stdout()).toContain("entrada/Revisada 1");
    expect(await readdir(path.join(rootDir, "evals", "calibration"))).toEqual(["a-mano.yaml"]);
  });

  it("says so when the review file doesn't exist", async () => {
    const h = harness();

    expect(await run(["--append", "evals/reviews/nada.yaml"], h.deps)).toBe(2);

    expect(h.stdout()).toContain("No se encuentra evals/reviews/nada.yaml");
  });
});
