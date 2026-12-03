// A list kept in this browser's storage (ADR 0003): the Favourites and the
// shopping list. Storage can be missing or throw: then the list works for the
// visit but isn't remembered.
import { useState } from "react";

interface EntrySchema<T> {
  safeParse(data: unknown): { success: true; data: T } | { success: false };
}

/**
 * The list stored under `key`. Invalid content is an empty list; an entry that
 * fails `schema`, or repeats an earlier entry's `idOf`, is dropped.
 */
export function loadStoredArray<T>(
  key: string,
  schema: EntrySchema<T>,
  idOf: (entry: T) => string,
): T[] {
  let stored: string | null;
  try {
    stored = localStorage.getItem(key);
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
  const entries: T[] = [];
  for (const entry of value) {
    const parsed = schema.safeParse(entry);
    if (parsed.success && !entries.some((kept) => idOf(kept) === idOf(parsed.data))) {
      entries.push(parsed.data);
    }
  }
  return entries;
}

export function saveStoredArray(key: string, entries: readonly unknown[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(entries));
  } catch {
    // Not remembered; the in-memory list still applies.
  }
}

/** State loaded once from storage; every update is saved back. */
export function useStoredState<T>(load: () => T, save: (value: T) => void): [T, (next: T) => void] {
  const [value, setValue] = useState<T>(load);
  return [
    value,
    (next) => {
      setValue(next);
      save(next);
    },
  ];
}
