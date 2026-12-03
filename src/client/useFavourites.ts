import { createContext, useState } from "react";
import type { ShownRecipeCard } from "../shared/recipes";
import { findSaved, type Favourites } from "./favourites";
import { loadFavourites, saveFavourites } from "./favourites-storage";

export interface FavouritesState {
  items: Favourites;
  /** «☆ Guardar» / «★ Guardada»: saves the card, or removes the Favourite holding it. */
  toggle: (card: ShownRecipeCard) => void;
  remove: (id: string) => void;
}

/** The Person's Favourites, remembered in this browser. */
export function useFavourites(): FavouritesState {
  const [items, setItems] = useState<Favourites>(loadFavourites);

  function update(next: Favourites) {
    setItems(next);
    saveFavourites(next);
  }

  return {
    items,
    toggle: (card) => {
      const saved = findSaved(items, card);
      update(
        saved === undefined
          ? [...items, { id: crypto.randomUUID(), savedAt: new Date().toISOString(), card }]
          : items.filter((favourite) => favourite !== saved),
      );
    },
    remove: (id) => {
      update(items.filter((favourite) => favourite.id !== id));
    },
  };
}

/** Lets the opened Recipe Card save to the Favourites that `App` holds. */
export const FavouritesContext = createContext<Pick<FavouritesState, "items" | "toggle">>({
  items: [],
  toggle: () => {},
});
