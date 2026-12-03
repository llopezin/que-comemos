import {
  ALLERGEN_IDS,
  PROFILE_ENTRY_LABELS,
  type AllergyProfile,
  type ProfileEntryId,
} from "../shared/allergens";

export interface AllergyProfileChecklistProps {
  profile: AllergyProfile;
  onToggle: (entry: ProfileEntryId) => void;
}

/** «Alergias e intolerancias»: the 14 Allergens, then lactose intolerance set apart. */
export function AllergyProfileChecklist({ profile, onToggle }: AllergyProfileChecklistProps) {
  const entry = (id: ProfileEntryId) => (
    <li key={id}>
      <label>
        <input
          type="checkbox"
          checked={profile.includes(id)}
          onChange={() => {
            onToggle(id);
          }}
        />{" "}
        {PROFILE_ENTRY_LABELS[id]}
      </label>
    </li>
  );

  return (
    <div className="allergy-profile">
      <fieldset>
        <legend className="visually-hidden">Alérgenos</legend>
        <ul className="allergy-list">{ALLERGEN_IDS.map(entry)}</ul>
      </fieldset>
      <fieldset className="allergy-intolerance">
        <legend className="visually-hidden">Intolerancias</legend>
        <ul className="allergy-list">{entry("lactose_intolerance")}</ul>
      </fieldset>
    </div>
  );
}
