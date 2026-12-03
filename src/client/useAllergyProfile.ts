import { useState } from "react";
import { PROFILE_ENTRY_IDS, type AllergyProfile, type ProfileEntryId } from "../shared/allergens";
import { loadProfile, saveProfile } from "./allergy-profile-storage";

export interface AllergyProfileState {
  /** The ticked entries, always in the fixed `PROFILE_ENTRY_IDS` order. */
  profile: AllergyProfile;
  toggle: (entry: ProfileEntryId) => void;
}

/** The Person's Allergy Profile, remembered in this browser. */
export function useAllergyProfile(): AllergyProfileState {
  const [profile, setProfile] = useState<AllergyProfile>(loadProfile);

  function toggle(entry: ProfileEntryId) {
    const ticked = new Set(profile);
    if (ticked.has(entry)) ticked.delete(entry);
    else ticked.add(entry);
    const next = PROFILE_ENTRY_IDS.filter((id) => ticked.has(id));
    setProfile(next);
    saveProfile(next);
  }

  return { profile, toggle };
}
