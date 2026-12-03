import { z } from "zod";

/** The 14 EU Allergens, with English ids in code. */
export const ALLERGEN_IDS = [
  "gluten",
  "crustaceans",
  "eggs",
  "fish",
  "peanuts",
  "soy",
  "milk",
  "tree_nuts",
  "celery",
  "mustard",
  "sesame",
  "sulphites",
  "lupin",
  "molluscs",
] as const;

export type AllergenId = (typeof ALLERGEN_IDS)[number];

/** Spanish labels for the UI and the prompt. */
export const ALLERGEN_LABELS: Readonly<Record<AllergenId, string>> = {
  gluten: "Gluten",
  crustaceans: "Crustáceos",
  eggs: "Huevo",
  fish: "Pescado",
  peanuts: "Cacahuetes",
  soy: "Soja",
  milk: "Leche",
  tree_nuts: "Frutos de cáscara",
  celery: "Apio",
  mustard: "Mostaza",
  sesame: "Sésamo",
  sulphites: "Sulfitos",
  lupin: "Altramuces",
  molluscs: "Moluscos",
};

export const allergenIdSchema = z.enum(ALLERGEN_IDS);

/** The 15 Allergy Profile entries: the 14 Allergens plus lactose intolerance. */
export const PROFILE_ENTRY_IDS = [...ALLERGEN_IDS, "lactose_intolerance"] as const;

export type ProfileEntryId = (typeof PROFILE_ENTRY_IDS)[number];

export const PROFILE_ENTRY_LABELS: Readonly<Record<ProfileEntryId, string>> = {
  ...ALLERGEN_LABELS,
  lactose_intolerance: "Intolerancia a la lactosa",
};

export const profileEntryIdSchema = z.enum(PROFILE_ENTRY_IDS);

/** The Allergy Profile: a set of entry ids, deduplicated, in the order first given. */
export const allergyProfileSchema = z
  .array(profileEntryIdSchema)
  .transform((entries) => [...new Set(entries)]);

export type AllergyProfile = readonly ProfileEntryId[];

/** The Allergen a profile entry checks against: lactose intolerance checks milk. */
export function entryAllergen(entry: ProfileEntryId): AllergenId {
  return entry === "lactose_intolerance" ? "milk" : entry;
}
