// The shopping list: the «Te falta» lines the Person collected from Recipe
// Cards. Items merge by normalised name; quantities are free text, so each
// recipe's quantity is kept rather than added up.
import { z } from "zod";

export const shoppingListItemSchema = z.object({
  /** The normalised name: what items merge on. */
  key: z.string().min(1),
  /** The first spelling added. */
  name: z.string().min(1),
  checked: z.boolean(),
  /** One entry per recipe. */
  sources: z.array(z.object({ recipe: z.string(), quantity: z.string() })).min(1),
});

export type ShoppingListItem = z.infer<typeof shoppingListItemSchema>;
export type ShoppingList = readonly ShoppingListItem[];

/** Trimmed, lowercased, accents stripped, internal whitespace collapsed. No plural or synonym matching. */
export function normaliseName(name: string): string {
  return name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim().replace(/\s+/g, " ");
}

/**
 * Adds a recipe's missing lines. A recipe already on an item has its
 * quantity replaced; a ticked item that gains a new recipe, or a new
 * quantity for one it has, is unticked.
 */
export function addMissing(
  list: ShoppingList,
  recipe: string,
  lines: readonly { name: string; quantity: string }[],
): ShoppingListItem[] {
  const items = list.map((item) => ({ ...item, sources: [...item.sources] }));
  for (const line of lines) {
    const key = normaliseName(line.name);
    if (key === "") continue;
    let item = items.find((candidate) => candidate.key === key);
    if (item === undefined) {
      item = { key, name: line.name.trim(), checked: false, sources: [] };
      items.push(item);
    }
    const source = { recipe, quantity: line.quantity };
    const index = item.sources.findIndex((existing) => existing.recipe === recipe);
    if (index === -1) {
      item.sources.push(source);
      item.checked = false;
    } else {
      // A new quantity on a ticked item: there is more to buy.
      if (item.sources[index]?.quantity !== source.quantity) item.checked = false;
      item.sources[index] = source;
    }
  }
  return items;
}
