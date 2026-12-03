// The shopping list lives only in this browser (ADR 0003), like the Allergy
// Profile.
import { shoppingListItemSchema, type ShoppingList, type ShoppingListItem } from "./shopping-list";
import { loadStoredArray, saveStoredArray } from "./stored-array";

export const SHOPPING_LIST_KEY = "qc.shoppingList";

/** The stored list. Invalid content is an empty list; an invalid item is dropped. */
export function loadShoppingList(): ShoppingListItem[] {
  return loadStoredArray(SHOPPING_LIST_KEY, shoppingListItemSchema, (item) => item.key);
}

export function saveShoppingList(list: ShoppingList): void {
  saveStoredArray(SHOPPING_LIST_KEY, list);
}
