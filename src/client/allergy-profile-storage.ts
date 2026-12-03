// The Allergy Profile lives only in this browser (ADR 0003). Storage can be
// missing or throw (blocked site data, private modes): then the profile simply
// isn't remembered.
import { allergyProfileSchema, PROFILE_ENTRY_IDS, type AllergyProfile } from "../shared/allergens";

export const PROFILE_KEY = "qc.allergyProfile";
/** Set once the Person has answered or skipped «¿Tienes alguna alergia?». */
export const PROMPT_DONE_KEY = "qc.allergyPromptDone";

/** The stored profile, validated against the shared schema; anything invalid is empty. */
export function loadProfile(): AllergyProfile {
  const stored = read(PROFILE_KEY);
  if (stored === null) return [];
  let value: unknown;
  try {
    value = JSON.parse(stored);
  } catch {
    return [];
  }
  const parsed = allergyProfileSchema.safeParse(value);
  if (!parsed.success) return [];
  return PROFILE_ENTRY_IDS.filter((id) => parsed.data.includes(id));
}

export function saveProfile(profile: AllergyProfile): void {
  write(PROFILE_KEY, JSON.stringify(profile));
}

export function isPromptDone(): boolean {
  return read(PROMPT_DONE_KEY) === "true";
}

export function markPromptDone(): void {
  write(PROMPT_DONE_KEY, "true");
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Not remembered; the in-memory value still applies.
  }
}
