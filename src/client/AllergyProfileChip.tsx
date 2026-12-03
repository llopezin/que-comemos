import { PROFILE_ENTRY_LABELS, type AllergyProfile } from "../shared/allergens";

export interface AllergyProfileChipProps {
  profile: AllergyProfile;
}

/** The header summary of the Allergy Profile that every proposal applies. */
export function AllergyProfileChip({ profile }: AllergyProfileChipProps) {
  return (
    <button type="button" className="mesa-profile-chip">
      {profileSummary(profile)}
    </button>
  );
}

function profileSummary(profile: AllergyProfile): string {
  if (profile.length === 0) return "Sin alergias";
  return `Alergias: ${profile.map((id) => PROFILE_ENTRY_LABELS[id]).join(", ")}`;
}
