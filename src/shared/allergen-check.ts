// The Allergen Check (ADR 0005 as amended): pure, shared. A card's Allergens
// are the union of the model's per-line declaration and the Spanish term
// dictionary's matches on each ingredient name. A card conflicts when any
// Allergy Profile entry's allergen remains after that entry's qualifier rule.
import { ALLERGEN_FREE_TERMS, ALLERGEN_TERMS } from "./allergen-dictionary";
import {
  ALLERGEN_IDS,
  entryAllergen,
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

/** Whether `allergen` remains on this line after `entry`'s qualifier rule. */
function lineConflicts(line: ReadLine, entry: ProfileEntryId, allergen: AllergenId): boolean {
  // "sin lactosa" removes milk from both sources, for lactose intolerance only,
  // but only for the ingredient it qualifies: any other milk on the line counts.
  if (entry === "lactose_intolerance" && line.sinLactosa)
    return line.foundOutside.lactosa.has("milk");
  // "sin gluten" removes the dictionary's gluten from the ingredient it qualifies;
  // the model's declaration still counts.
  if (entry === "gluten" && line.sinGluten) {
    return line.declared.has("gluten") || line.foundOutside.gluten.has("gluten");
  }
  return line.declared.has(allergen) || line.found.has(allergen);
}

function inOrder(ids: ReadonlySet<AllergenId>): AllergenId[] {
  return ALLERGEN_IDS.filter((id) => ids.has(id));
}

// --- Reading one ingredient line -------------------------------------------

export type Qualifier = (typeof QUALIFIERS)[number];

interface ReadLine {
  declared: ReadonlySet<AllergenId>;
  found: ReadonlySet<AllergenId>;
  /** The dictionary's matches outside the ingredient each qualifier qualifies. */
  foundOutside: Readonly<Record<Qualifier, ReadonlySet<AllergenId>>>;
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
    words: normaliseWords(phrase),
    allergens,
  })),
  ...ALLERGEN_FREE_TERMS.map((phrase) => ({ words: normaliseWords(phrase), allergens: [] })),
].sort((a, b) => b.words.length - a.words.length);

/** The only "sin X" qualifiers honoured; no other is. */
const QUALIFIERS = ["gluten", "lactosa"] as const;

/** Words that join two ingredients on one line: a qualifier never reaches back over them. */
const JOINERS: ReadonlySet<string> = new Set(["y", "e", "o", "u", "con"]);

interface Match {
  allergens: readonly AllergenId[];
  qualifiedBy: Set<Qualifier>;
}

function readLine(line: IngredientLine): ReadLine {
  const tokens = normaliseWords(line.name);
  const matches: Match[] = [];
  /** The last ingredient matched since the last joiner: what a qualifier qualifies. */
  let current: Match | undefined;
  let recognised = false;
  const qualifiers = new Set<Qualifier>();

  for (let i = 0; i < tokens.length;) {
    const token = tokens[i] as string;
    const qualifier = qualifierAt(tokens, i);
    if (qualifier !== undefined) {
      // A qualifier is a break: its words match nothing and no phrase spans it.
      qualifiers.add(qualifier);
      current?.qualifiedBy.add(qualifier);
      i += 2;
      continue;
    }
    if (JOINERS.has(token)) current = undefined;
    const term = TERMS.find((candidate) => matchesAt(candidate.words, tokens, i));
    if (term === undefined) {
      i += 1;
      continue;
    }
    recognised = true;
    current = { allergens: term.allergens, qualifiedBy: new Set() };
    matches.push(current);
    i += term.words.length;
  }

  const outside = (qualifier: Qualifier) =>
    new Set(matches.filter((m) => !m.qualifiedBy.has(qualifier)).flatMap((m) => m.allergens));

  return {
    declared: new Set(line.allergens),
    found: new Set(matches.flatMap((m) => m.allergens)),
    foundOutside: { gluten: outside("gluten"), lactosa: outside("lactosa") },
    recognised,
    sinGluten: qualifiers.has("gluten"),
    sinLactosa: qualifiers.has("lactosa"),
  };
}

function matchesAt(term: readonly string[], tokens: readonly string[], at: number) {
  return term.every((word, offset) => {
    const token = tokens[at + offset];
    return token !== undefined && isForm(token, word);
  });
}

/**
 * The qualifier a «sin gluten» or «sin lactosa» starting at `at` names, if
 * any. Exported so the evals read a qualifier as the check does.
 */
export function qualifierAt(tokens: readonly string[], at: number): Qualifier | undefined {
  if (tokens[at] !== "sin") return undefined;
  return QUALIFIERS.find((q) => q === tokens[at + 1]);
}

/**
 * The normalised word itself or a simple plural of it: +s, +es, and z → ces.
 * Exported so the evals fold plurals as the check does.
 */
export function isForm(token: string, word: string): boolean {
  if (token === word || token === `${word}s` || token === `${word}es`) return true;
  return word.endsWith("z") && token === `${word.slice(0, -1)}ces`;
}

/**
 * The Allergen Check's normaliser: lowercase, accents stripped, split into
 * whole words. Exported so the evals' Have check matches the same way.
 */
export function normaliseWords(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== "");
}
