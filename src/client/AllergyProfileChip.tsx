import { PROFILE_ENTRY_LABELS, type AllergyProfile } from "../shared/allergens";

export interface AllergyProfileChipProps {
  profile: AllergyProfile;
  /** The id of the profile section the chip opens as a drawer on narrow screens. */
  controls: string;
  drawerOpen: boolean;
  onToggleDrawer: () => void;
}

/** The header summary of the Allergy Profile that every proposal applies. */
export function AllergyProfileChip({
  profile,
  controls,
  drawerOpen,
  onToggleDrawer,
}: AllergyProfileChipProps) {
  return (
    <button
      type="button"
      className="mesa-profile-chip"
      aria-controls={controls}
      aria-expanded={drawerOpen}
      onClick={onToggleDrawer}
    >
      {profileSummary(profile)}
    </button>
  );
}

function profileSummary(profile: AllergyProfile): string {
  if (profile.length === 0) return "Sin alergias";
  return `Alergias: ${profile.map((id) => PROFILE_ENTRY_LABELS[id]).join(", ")}`;
}
