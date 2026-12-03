import { createContext, useState } from "react";
import type { IngredientLine } from "../shared/recipes";
import { addMissing, type ShoppingList } from "./shopping-list";
import { loadShoppingList, saveShoppingList } from "./shopping-list-storage";

export interface ShoppingListState {
  items: ShoppingList;
  /** Adds a card's «Te falta» lines under its name. */
  add: (recipe: string, missing: readonly IngredientLine[]) => void;
  toggle: (key: string) => void;
  remove: (key: string) => void;
  clear: () => void;
}

/** The Person's shopping list, remembered in this browser. */
export function useShoppingList(): ShoppingListState {
  const [items, setItems] = useState<ShoppingList>(loadShoppingList);

  function update(next: ShoppingList) {
    setItems(next);
    saveShoppingList(next);
  }

  return {
    items,
    add: (recipe, missing) => {
      update(addMissing(items, recipe, missing));
    },
    toggle: (key) => {
      update(items.map((item) => (item.key === key ? { ...item, checked: !item.checked } : item)));
    },
    remove: (key) => {
      update(items.filter((item) => item.key !== key));
    },
    clear: () => {
      update([]);
    },
  };
}

/** Lets the opened Recipe Card add to the list that `App` holds. */
export const AddToShoppingListContext = createContext<ShoppingListState["add"]>(() => {});
