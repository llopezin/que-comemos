// The shopping list lives only in this browser (ADR 0003), like the Allergy
// Profile. Storage can be missing or throw: then the list works for the visit
// but isn't remembered.
import { shoppingListItemSchema, type ShoppingList, type ShoppingListItem } from "./shopping-list";

export const SHOPPING_LIST_KEY = "qc.shoppingList";

/** The stored list. Invalid content is an empty list; an invalid item is dropped. */
export function loadShoppingList(): ShoppingListItem[] {
  let stored: string | null;
  try {
    stored = localStorage.getItem(SHOPPING_LIST_KEY);
  } catch {
    return [];
  }
  if (stored === null) return [];
  let value: unknown;
  try {
    value = JSON.parse(stored);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  const items: ShoppingListItem[] = [];
  for (const entry of value) {
    const parsed = shoppingListItemSchema.safeParse(entry);
    if (parsed.success && !items.some((item) => item.key === parsed.data.key)) {
      items.push(parsed.data);
    }
  }
  return items;
}

export function saveShoppingList(list: ShoppingList): void {
  try {
    localStorage.setItem(SHOPPING_LIST_KEY, JSON.stringify(list));
  } catch {
    // Not remembered; the in-memory list still applies.
  }
}
