import type { ProposeRecipesInput } from "../ai-client";

/** The attempt kind, derived from the input. A regeneration's correction call keeps its own label. */
export type Repair = "initial" | "correction" | "regeneration" | "regeneration_correction";

/** The `quecomemos.repair` of a recipes call, whichever provider serves it. */
export function repairOf(input: ProposeRecipesInput): Repair {
  const regeneration = input.avoidAllergens !== undefined && input.avoidAllergens.length > 0;
  if (input.correction !== undefined)
    return regeneration ? "regeneration_correction" : "correction";
  return regeneration ? "regeneration" : "initial";
}
