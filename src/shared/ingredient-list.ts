import { z } from "zod";

/** The most code points an Ingredient List may have. The client counter and the server both use it. */
export const INGREDIENT_LIST_MAX = 1000;

/** The Ingredient List as typed: free text. Blank and length are checked separately. */
export const ingredientListSchema = z.string();

export type IngredientList = z.infer<typeof ingredientListSchema>;

/** Length in code points, so "piñón 🥚" is 7. The one count the client and the server share. */
export function codePointLength(text: string): number {
  let length = 0;
  for (const _ of text) length += 1;
  return length;
}

/** "Empty" means blank after trimming. */
export function isBlank(text: string): boolean {
  return text.trim() === "";
}
