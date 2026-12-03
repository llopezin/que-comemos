import { useState } from "react";
import { PROFILE_ENTRY_IDS, type AllergyProfile, type ProfileEntryId } from "../shared/allergens";

export interface AllergyProfileState {
  /** The ticked entries, always in the fixed `PROFILE_ENTRY_IDS` order. */
  profile: AllergyProfile;
  toggle(entry: ProfileEntryId): void;
}

/** The Person's Allergy Profile. */
export function useAllergyProfile(): AllergyProfileState {
  const [profile, setProfile] = useState<AllergyProfile>([]);

  function toggle(entry: ProfileEntryId) {
    setProfile((current) => {
      const ticked = new Set(current);
      if (ticked.has(entry)) ticked.delete(entry);
      else ticked.add(entry);
      return PROFILE_ENTRY_IDS.filter((id) => ticked.has(id));
    });
  }

  return { profile, toggle };
}
