// What an Adaptation changed on the Recipe Card, for the highlights. The
// client computes it: the server never reports changes.
import type { ShownRecipeCard } from "../shared/recipes";

export interface CardDiff {
  name: boolean;
  minutes: boolean;
  servings: boolean;
  /** Indexes, in the new card, of the ingredient lines added or changed. */
  ingredients: ReadonlySet<number>;
  /** Indexes, in the new card, of the steps added or reworded. */
  steps: ReadonlySet<number>;
}

type Line = ShownRecipeCard["ingredients"][number];

/**
 * Old card vs new. A line is matched by its name (case and surrounding spaces
 * ignored) and counts as changed when its quantity or its have flag differs.
 * A step counts as changed when the old card has no step with the same text.
 */
export function diffCards(before: ShownRecipeCard, after: ShownRecipeCard): CardDiff {
  const oldLines = new Map(before.ingredients.map((line) => [key(line.name), line]));
  const oldSteps = new Set(before.steps.map(key));
  return {
    name: before.name !== after.name,
    minutes: before.minutes !== after.minutes,
    servings: before.servings !== after.servings,
    ingredients: indexesWhere(after.ingredients, (line) =>
      lineChanged(oldLines.get(key(line.name)), line),
    ),
    steps: indexesWhere(after.steps, (step) => !oldSteps.has(key(step))),
  };
}

function lineChanged(old: Line | undefined, line: Line): boolean {
  return (
    old === undefined || old.quantity.trim() !== line.quantity.trim() || old.have !== line.have
  );
}

function indexesWhere<T>(items: readonly T[], test: (item: T) => boolean): Set<number> {
  const indexes = new Set<number>();
  items.forEach((item, index) => {
    if (test(item)) indexes.add(index);
  });
  return indexes;
}

function key(text: string): string {
  return text.trim().toLowerCase();
}
