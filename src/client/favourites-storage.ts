// Favourites live only in this browser (ADR 0003), like the shopping list.
import { favouriteSchema, type Favourite, type Favourites } from "./favourites";
import { loadStoredArray, saveStoredArray } from "./stored-array";

export const FAVOURITES_KEY = "qc.favourites";

/** The stored Favourites. Invalid content is none; an invalid or outdated entry is dropped. */
export function loadFavourites(): Favourite[] {
  return loadStoredArray(FAVOURITES_KEY, favouriteSchema, (favourite) => favourite.id);
}

export function saveFavourites(favourites: Favourites): void {
  saveStoredArray(FAVOURITES_KEY, favourites);
}
