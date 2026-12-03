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
 * ignored), lines that share a name in order, and counts as changed when its
 * quantity or its have flag differs.
 * A step counts as changed when the old card has no step with the same text.
 */
export function diffCards(before: ShownRecipeCard, after: ShownRecipeCard): CardDiff {
  /** The old lines by name, in order: each new line takes the first one left. */
  const oldLines = new Map<string, Line[]>();
  for (const line of before.ingredients) {
    const name = key(line.name);
    oldLines.set(name, [...(oldLines.get(name) ?? []), line]);
  }
  const oldSteps = new Set(before.steps.map(key));
  return {
    name: before.name !== after.name,
    minutes: before.minutes !== after.minutes,
    servings: before.servings !== after.servings,
    ingredients: indexesWhere(after.ingredients, (line) =>
      lineChanged(oldLines.get(key(line.name))?.shift(), line),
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
