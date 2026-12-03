// Favourites live only in this browser (ADR 0003), like the shopping list.
// Storage can be missing or throw: then they work for the visit but aren't
// remembered.
import { favouriteSchema, type Favourite, type Favourites } from "./favourites";

export const FAVOURITES_KEY = "qc.favourites";

/** The stored Favourites. Invalid content is none; an invalid or outdated entry is dropped. */
export function loadFavourites(): Favourite[] {
  let stored: string | null;
  try {
    stored = localStorage.getItem(FAVOURITES_KEY);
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
  const favourites: Favourite[] = [];
  for (const entry of value) {
    const parsed = favouriteSchema.safeParse(entry);
    if (parsed.success && !favourites.some((favourite) => favourite.id === parsed.data.id)) {
      favourites.push(parsed.data);
    }
  }
  return favourites;
}

export function saveFavourites(favourites: Favourites): void {
  try {
    localStorage.setItem(FAVOURITES_KEY, JSON.stringify(favourites));
  } catch {
    // Not remembered; the in-memory Favourites still apply.
  }
}
