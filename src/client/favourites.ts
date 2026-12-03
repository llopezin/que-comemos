// Favourites: snapshots of Recipe Cards as they were on screen, Adaptations
// included. Saving never edits a snapshot in place: a changed card is a new
// Favourite.
import { z } from "zod";
import { shownRecipeCardSchema, type ShownRecipeCard } from "../shared/recipes";

export const favouriteSchema = z.object({
  id: z.string().min(1),
  /** ISO instant. */
  savedAt: z.string(),
  card: shownRecipeCardSchema,
});

export type Favourite = z.infer<typeof favouriteSchema>;
export type Favourites = readonly Favourite[];

/** The Favourite holding exactly this card, if one is saved. */
export function findSaved(favourites: Favourites, card: ShownRecipeCard): Favourite | undefined {
  return favourites.find((favourite) => sameValue(favourite.card, card));
}

/** Structural equality over JSON values, whatever the key order. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => sameValue(item, b[index]))
    );
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => Object.hasOwn(right, key) && sameValue(left[key], right[key]))
  );
}
