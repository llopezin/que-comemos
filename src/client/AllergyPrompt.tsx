import { useId } from "react";

export interface AllergyPromptProps {
  /** Proponer was pressed: the first proposal waits for an answer. */
  held: boolean;
  /** «Sí»: the Person wants to tick their profile now. */
  onYes: () => void;
  /** «No tengo» or «Ahora no»: answered or skipped. */
  onDismiss: () => void;
}

/**
 * The light, skippable first-use question. The first proposal waits for it:
 * once answered or skipped, it never holds Proponer again.
 */
export function AllergyPrompt({ held, onYes, onDismiss }: AllergyPromptProps) {
  const headingId = useId();
  return (
    <section className="allergy-prompt" aria-labelledby={headingId}>
      <p id={headingId}>¿Tienes alguna alergia?</p>
      <p role="status" className="allergy-prompt-held">
        {held ? "Antes de proponer recetas, dinos si tienes alguna alergia o intolerancia." : ""}
      </p>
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
