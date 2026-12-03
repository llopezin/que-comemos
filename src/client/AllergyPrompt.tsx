import { useId } from "react";

export interface AllergyPromptProps {
  /** «Sí»: the Person wants to tick their profile now. */
  onYes: () => void;
  /** «No tengo» or «Ahora no»: answered or skipped. */
  onDismiss: () => void;
}

/** The light, skippable first-use question. It never blocks Proponer. */
export function AllergyPrompt({ onYes, onDismiss }: AllergyPromptProps) {
  const headingId = useId();
  return (
    <section className="allergy-prompt" aria-labelledby={headingId}>
      <p id={headingId}>¿Tienes alguna alergia?</p>
      <button type="button" onClick={onYes}>
        Sí, marcarlas
      </button>
      <button type="button" onClick={onDismiss}>
        No tengo
      </button>
      <button type="button" onClick={onDismiss}>
        Ahora no
      </button>
    </section>
  );
}
