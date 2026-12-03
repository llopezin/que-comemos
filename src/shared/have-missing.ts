import type { IngredientLine } from "./recipes";

export interface HaveMissing<Line extends IngredientLine> {
  have: Line[];
  missing: Line[];
}

/** Splits a card's lines by the model's `have` flag. Code does no fuzzy matching. */
export function splitHaveMissing<Line extends IngredientLine>(
  lines: readonly Line[],
): HaveMissing<Line> {
  return {
    have: lines.filter((line) => line.have),
    missing: lines.filter((line) => !line.have),
  };
}
