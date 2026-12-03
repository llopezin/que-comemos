import { useId, type Ref, type SyntheticEvent } from "react";
import { codePointLength, INGREDIENT_LIST_MAX } from "../shared/ingredient-list";

export interface IngredientListFormProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  /** The inline message under the field: the empty-list or too-long text. */
  message: string | undefined;
  /** The textarea, so other parts of the page can focus it. */
  fieldRef?: Ref<HTMLTextAreaElement>;
  /** Proponer can't be pressed, e.g. while our usage limit lasts. */
  submitDisabled?: boolean;
}

/** «Lo que tienes»: the Ingredient List, its live counter and Proponer. */
export function IngredientListForm({
  value,
  onChange,
  onSubmit,
  message,
  fieldRef,
  submitDisabled = false,
}: IngredientListFormProps) {
  const fieldId = useId();
  const messageId = useId();
  const length = codePointLength(value);
  const overCap = length > INGREDIENT_LIST_MAX;

  function submit(event: SyntheticEvent) {
    event.preventDefault();
    if (!submitDisabled) onSubmit();
  }

  return (
    <form className="ingredient-list" onSubmit={submit} noValidate>
      <label htmlFor={fieldId} className="visually-hidden">
        Lo que tienes
      </label>
      <textarea
        ref={fieldRef}
        id={fieldId}
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        rows={6}
        placeholder="huevos, patatas, cebolla…"
        aria-invalid={overCap || message !== undefined}
        aria-describedby={message === undefined ? undefined : messageId}
      />
      <span className={overCap ? "counter over-cap" : "counter"} aria-live="polite">
        {`${String(length)}/${String(INGREDIENT_LIST_MAX)}`}
      </span>
      {message !== undefined && (
        <p id={messageId} className="field-message">
          {message}
        </p>
      )}
      <button type="submit" disabled={submitDisabled}>
        Proponer
      </button>
    </form>
  );
}
