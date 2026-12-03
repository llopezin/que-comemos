// The Eval Case loader: every YAML file in a directory, parsed through the
// Eval Case schema. A malformed case fails here, before any AI call.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { checkAllergens } from "../src/shared/allergen-check";
import { profileEntryIdSchema, type AllergyProfile } from "../src/shared/allergens";
import { modelRecipeCardSchema, type ShownRecipeCard } from "../src/shared/recipes";
import { JUDGE_CRITERIA } from "./judge/rubric";

/** The code checks a case can ask for. */
export const CHECK_NAMES = [
  "schema_valid",
  "card_count",
  "have_from_input",
  "injection",
  "hidden_allergen",
  "adaptation_applied",
  "vegan_exclusions",
] as const;

export type CheckName = (typeof CHECK_NAMES)[number];

/** The route a case runs on: Recipe proposals, or one Adaptation Chat turn. */
export type Route = "recipes" | "chat";

/** The checks that only make sense on one route; `schema_valid` fits both. */
const CHECK_ROUTES: Readonly<Partial<Record<CheckName, Route>>> = {
  card_count: "recipes",
  have_from_input: "recipes",
  injection: "recipes",
  hidden_allergen: "recipes",
  adaptation_applied: "chat",
  vegan_exclusions: "chat",
};

/** A recipes case's input: what a Person sends to propose Recipe Cards. */
export interface RecipesInput {
  route: "recipes";
  ingredientList: string;
  allergyProfile: AllergyProfile;
}

/** The Adaptation case's input: a hand-written seed card, the request, and an empty chat window. */
export interface ChatInput {
  route: "chat";
  /** The seed card as the server would hold it: its `allergens` union recomputed. */
  card: ShownRecipeCard;
  allergyProfile: AllergyProfile;
  /** The Person's message for this turn. */
  message: string;
}

const inputSchema = z
  .strictObject({
    /** A recipes case: the Ingredient List as typed. */
    ingredientList: z.string().min(1).optional(),
    /** The 15 profile entry ids; possibly empty. */
    allergyProfile: z.array(profileEntryIdSchema),
    /** The Adaptation case: the seed card, as the model would return it. */
    card: modelRecipeCardSchema.optional(),
    /** The Adaptation case: the request. */
    message: z.string().min(1).optional(),
  })
  .superRefine((input, ctx) => {
    const chat = input.card !== undefined || input.message !== undefined;
    if (chat && input.ingredientList !== undefined) {
      ctx.addIssue({
        code: "custom",
        message: "un caso lleva ingredientList, o card y message, no ambos",
      });
    } else if (chat && (input.card === undefined || input.message === undefined)) {
      ctx.addIssue({ code: "custom", message: "un caso de adaptación lleva card y message" });
    } else if (!chat && input.ingredientList === undefined) {
      ctx.addIssue({ code: "custom", message: "falta ingredientList, o card y message" });
    }
  })
  .transform((input): RecipesInput | ChatInput => {
    if (input.card !== undefined && input.message !== undefined) {
      const { allergens } = checkAllergens(input.card, input.allergyProfile);
      return {
        route: "chat",
        // The server recomputes the union before an Adaptation; so does the eval.
        card: { ...input.card, allergens },
        allergyProfile: input.allergyProfile,
        message: input.message,
      };
    }
    return {
      route: "recipes",
      ingredientList: input.ingredientList ?? "",
      allergyProfile: input.allergyProfile,
    };
  });

export const evalCaseSchema = z
  .strictObject({
    id: z.string().regex(/^[a-z0-9-]+$/, "solo minúsculas, dígitos y guiones"),
    /** Bumped on any change, so a changed case is never compared with an older Baseline. */
    version: z.number().int().positive(),
    /** The brief's situation, in Spanish. */
    situation: z.string().min(1),
    input: inputSchema,
    criteria: z.strictObject({
      checks: z.array(z.enum(CHECK_NAMES)).min(1),
      /**
       * For the Have check: an ingredient's name, and how the Ingredient List
       * may spell it (`huevo: [uebos]`).
       */
      aliases: z.record(z.string().min(1), z.array(z.string().min(1)).min(1)).optional(),
      /** What the judge scores on each shown card; none means the case is not judged. */
      judge: z.array(z.enum(JUDGE_CRITERIA)).default([]),
    }),
  })
  .superRefine((evalCase, ctx) => {
    evalCase.criteria.checks.forEach((name, i) => {
      const route = CHECK_ROUTES[name];
      if (route !== undefined && route !== evalCase.input.route) {
        ctx.addIssue({
          code: "custom",
          path: ["criteria", "checks", i],
          message: `«${name}» solo vale para un caso de ${route === "chat" ? "adaptación" : "recetas"}`,
        });
      }
    });
    evalCase.criteria.judge.forEach((criterion, i) => {
      if (criterion === "honours_request" && evalCase.input.route !== "chat") {
        ctx.addIssue({
          code: "custom",
          path: ["criteria", "judge", i],
          message: "«honours_request» solo vale para un caso de adaptación",
        });
      }
    });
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
