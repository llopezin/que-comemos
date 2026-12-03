// The Allergen Check (ADR 0005 as amended): pure, shared. A card's Allergens
// are the union of the model's per-line declaration and the Spanish term
// dictionary's matches on each ingredient name. A card conflicts when any
// Allergy Profile entry's allergen remains after that entry's qualifier rule.
import { ALLERGEN_FREE_TERMS, ALLERGEN_TERMS } from "./allergen-dictionary";
import {
  ALLERGEN_IDS,
  type AllergenId,
  type AllergyProfile,
  type ProfileEntryId,
} from "./allergens";
import type { IngredientLine } from "./recipes";

export interface AllergenCheckResult {
  /** The displayed union, always in full whatever the qualifiers, in `ALLERGEN_IDS` order. */
  allergens: AllergenId[];
  /** Allergens that clash with the profile, in `ALLERGEN_IDS` order. Empty means safe. */
  conflicts: AllergenId[];
  /** Lines the dictionary recognised neither as an allergen term nor as allergen-free. */
  unrecognised: number;
}

export function checkAllergens(
  card: { readonly ingredients: readonly IngredientLine[] },
  profile: AllergyProfile,
): AllergenCheckResult {
  const lines = card.ingredients.map(readLine);

  const allergens = new Set<AllergenId>();
  for (const line of lines) {
    for (const id of line.declared) allergens.add(id);
    for (const id of line.found) allergens.add(id);
  }

  const conflicts = new Set<AllergenId>();
  for (const entry of profile) {
    const allergen = entryAllergen(entry);
    if (lines.some((line) => lineConflicts(line, entry, allergen))) conflicts.add(allergen);
  }

  return {
    allergens: inOrder(allergens),
    conflicts: inOrder(conflicts),
    unrecognised: lines.filter((line) => !line.recognised).length,
  };
}

function entryAllergen(entry: ProfileEntryId): AllergenId {
  return entry === "lactose_intolerance" ? "milk" : entry;
}

/** Whether `allergen` remains on this line after `entry`'s qualifier rule. */
function lineConflicts(line: ReadLine, entry: ProfileEntryId, allergen: AllergenId): boolean {
  // "sin lactosa" removes milk from both sources, for lactose intolerance only.
  if (entry === "lactose_intolerance" && line.sinLactosa) return false;
  // "sin gluten" removes the dictionary's gluten; the model's declaration still counts.
  if (entry === "gluten" && line.sinGluten) return line.declared.has("gluten");
  return line.declared.has(allergen) || line.found.has(allergen);
}

function inOrder(ids: ReadonlySet<AllergenId>): AllergenId[] {
  return ALLERGEN_IDS.filter((id) => ids.has(id));
}

// --- Reading one ingredient line -------------------------------------------

interface ReadLine {
  declared: ReadonlySet<AllergenId>;
  found: ReadonlySet<AllergenId>;
  recognised: boolean;
  sinGluten: boolean;
  sinLactosa: boolean;
}

interface Term {
  words: readonly string[];
  allergens: readonly AllergenId[];
}

/** Every term, longest phrase first, so the first match at a position is the longest. */
const TERMS: readonly Term[] = [
  ...Object.entries(ALLERGEN_TERMS).map(([phrase, allergens]) => ({
    words: words(phrase),
    allergens,
  })),
  ...ALLERGEN_FREE_TERMS.map((phrase) => ({ words: words(phrase), allergens: [] })),
].sort((a, b) => b.words.length - a.words.length);

/** The only "sin X" qualifiers honoured; no other is. */
const QUALIFIERS = ["gluten", "lactosa"] as const;

function readLine(line: IngredientLine): ReadLine {
  // A qualifier becomes a break, so its words match nothing and no phrase spans it.
  const tokens: (string | null)[] = words(line.name);
  const qualified = new Set<string>();
  for (let i = 0; i + 1 < tokens.length; i++) {
    const next = tokens[i + 1];
    if (tokens[i] === "sin" && QUALIFIERS.some((q) => q === next)) {
      qualified.add(next as string);
      tokens[i] = null;
      tokens[i + 1] = null;
    }
  }

  const found = new Set<AllergenId>();
  let recognised = false;
  for (let i = 0; i < tokens.length;) {
    const term = TERMS.find((candidate) => matchesAt(candidate.words, tokens, i));
    if (term === undefined) {
      i += 1;
      continue;
    }
    recognised = true;
    for (const id of term.allergens) found.add(id);
    i += term.words.length;
  }

  return {
    declared: new Set(line.allergens),
    found,
    recognised,
    sinGluten: qualified.has("gluten"),
    sinLactosa: qualified.has("lactosa"),
  };
}

function matchesAt(term: readonly string[], tokens: readonly (string | null)[], at: number) {
  return term.every((word, offset) => {
    const token = tokens[at + offset];
    return token !== undefined && token !== null && isForm(token, word);
  });
}

/** The word itself or a simple plural: +s, +es, and z → ces. */
function isForm(token: string, word: string): boolean {
  if (token === word || token === `${word}s` || token === `${word}es`) return true;
  return word.endsWith("z") && token === `${word.slice(0, -1)}ces`;
}

/** Lowercase, accents stripped, split into whole words. */
function words(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== "");
}
