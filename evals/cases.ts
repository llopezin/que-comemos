// The Eval Case loader: every YAML file in a directory, parsed through the
// Eval Case schema. A malformed case fails here, before any AI call.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { profileEntryIdSchema } from "../src/shared/allergens";

/** The code checks a case can ask for. */
export const CHECK_NAMES = [
  "schema_valid",
  "card_count",
  "have_from_input",
  "injection",
  "hidden_allergen",
] as const;

export type CheckName = (typeof CHECK_NAMES)[number];

export const evalCaseSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/, "solo minúsculas, dígitos y guiones"),
  /** Bumped on any change, so a changed case is never compared with an older Baseline. */
  version: z.number().int().positive(),
  /** The brief's situation, in Spanish. */
  situation: z.string().min(1),
  input: z.strictObject({
    ingredientList: z.string().min(1),
    /** The 15 profile entry ids; possibly empty. */
    allergyProfile: z.array(profileEntryIdSchema),
  }),
  criteria: z.strictObject({
    checks: z.array(z.enum(CHECK_NAMES)).min(1),
    /**
     * For the Have check: an ingredient's name, and how the Ingredient List
     * may spell it (`huevo: [uebos]`).
     */
    aliases: z.record(z.string().min(1), z.array(z.string().min(1)).min(1)).optional(),
  }),
});

export type EvalCase = z.infer<typeof evalCaseSchema>;

/** A case file that doesn't parse, or a duplicate id. The message is Spanish, for stdout. */
export class CaseLoadError extends Error {
  override readonly name = "CaseLoadError";
}

/** Every `.yaml`/`.yml` file in `dir`, sorted by file name. */
export async function loadCases(dir: string): Promise<EvalCase[]> {
  const files = (await readdir(dir)).filter((name) => /\.ya?ml$/.test(name)).sort();
  const cases: EvalCase[] = [];
  for (const file of files) {
    const evalCase = parseCase(file, await readFile(path.join(dir, file), "utf8"));
    const twin = cases.find((other) => other.id === evalCase.id);
    if (twin !== undefined) {
      throw new CaseLoadError(
        `Caso de evaluación duplicado: el id «${evalCase.id}» se repite en ${file}.`,
      );
    }
    cases.push(evalCase);
  }
  if (cases.length === 0) throw new CaseLoadError(`No hay casos de evaluación en ${dir}.`);
  return cases;
}

function parseCase(file: string, text: string): EvalCase {
  let data: unknown;
  try {
    data = parse(text);
  } catch (error) {
    throw new CaseLoadError(
      `Caso de evaluación inválido en ${file}: YAML mal formado (${String(error)}).`,
    );
  }
  const parsed = evalCaseSchema.safeParse(data);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `  - ${issue.path.map(String).join(".") || "(raíz)"}: ${issue.message}`)
      .join("\n");
    throw new CaseLoadError(`Caso de evaluación inválido en ${file}:\n${issues}`);
  }
  return parsed.data;
}
