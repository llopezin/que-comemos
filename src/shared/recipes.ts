import { z } from "zod";
import { ALLERGEN_IDS, allergenIdSchema } from "./allergens";

/** Allergen ids compared case-insensitively: casing is normalised before the enum check. */
const declaredAllergenSchema = z.preprocess(
  (value) => (typeof value === "string" ? value.trim().toLowerCase() : value),
  z.enum(ALLERGEN_IDS),
);

export const ingredientLineSchema = z.object({
  name: z.string().min(1),
  /** Free text in metric units, e.g. "200 g". */
  quantity: z.string(),
  /** What the model declares this line contains. */
  allergens: z.array(declaredAllergenSchema),
  /** The model's typo-tolerant judgement of whether the line is in the Ingredient List. */
  have: z.boolean(),
});

export type IngredientLine = z.infer<typeof ingredientLineSchema>;

/** A Recipe Card as the model returns it. */
export const modelRecipeCardSchema = z.object({
  name: z.string().min(1),
  minutes: z.number().int().positive(),
  servings: z.number().int().positive(),
  ingredients: z.array(ingredientLineSchema).min(1),
  steps: z.array(z.string().min(1)).min(1),
});

export type ModelRecipeCard = z.infer<typeof modelRecipeCardSchema>;

export const MIN_PROPOSALS = 2;
export const MAX_PROPOSALS = 4;

/** The model's whole structured output for a proposals call. */
export const modelOutputSchema = z.object({
  cards: z.array(modelRecipeCardSchema).min(MIN_PROPOSALS).max(MAX_PROPOSALS),
});

export type ModelOutput = z.infer<typeof modelOutputSchema>;

/** What the browser receives: the model card plus the Allergen Check's `allergens` union. */
export const shownRecipeCardSchema = modelRecipeCardSchema.extend({
  ingredients: z.array(ingredientLineSchema.extend({ allergens: z.array(allergenIdSchema) })),
  allergens: z.array(allergenIdSchema),
});

export type ShownRecipeCard = z.infer<typeof shownRecipeCardSchema>;
