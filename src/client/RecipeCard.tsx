import { useId } from "react";
import { ALLERGEN_LABELS } from "../shared/allergens";
import { splitHaveMissing } from "../shared/have-missing";
import type { ShownRecipeCard } from "../shared/recipes";
import type { CardDiff } from "./card-diff";

export const DISCLAIMER = "Información orientativa. Revisa siempre las etiquetas de los productos.";

type Line = ShownRecipeCard["ingredients"][number];

export interface RecipeCardProps {
  card: ShownRecipeCard;
  /** What the last Adaptation changed: highlighted, with the «Ficha actualizada» note. */
  highlights?: CardDiff | undefined;
  /** A new card is on its way: this one is dimmed. */
  pending?: boolean;
  /** «🛒 Añadir lo que falta a la lista»: given the card's «Te falta» lines. */
  onAddMissing?: ((missing: Line[]) => void) | undefined;
  /** The «Te falta» lines of this card were just added. */
  added?: boolean;
  /** «☆ Guardar» / «★ Guardada». */
  onToggleSaved?: (() => void) | undefined;
  /** This exact card is a Favourite. */
  saved?: boolean;
}

/** The full Recipe Card: Have / Missing columns, numbered steps, allergens and the disclaimer. */
export function RecipeCard({
  card,
  highlights,
  pending = false,
  onAddMissing,
  added = false,
  onToggleSaved,
  saved = false,
}: RecipeCardProps) {
  const { have, missing } = splitHaveMissing(card.ingredients);
  const stepsId = useId();
  const changed = (isChanged: boolean | undefined) => (isChanged ? "changed" : undefined);
  const lineChanged = (line: Line) =>
    highlights?.ingredients.has(card.ingredients.indexOf(line)) ?? false;
  return (
    <article
      className={pending ? "recipe-card recipe-card-pending" : "recipe-card"}
      aria-busy={pending}
    >
      {pending && (
        <p className="recipe-card-status" role="status">
          Preparando la ficha actualizada…
        </p>
      )}
      {highlights !== undefined && (
        <p className="recipe-card-updated" role="status">
          Ficha actualizada · los cambios están resaltados
        </p>
      )}
      <h2 className={changed(highlights?.name)}>{card.name}</h2>
      <p className="recipe-card-meta">
        <span className={changed(highlights?.minutes)}>{`${String(card.minutes)} min`}</span>
        <span className={changed(highlights?.servings)}>{`${String(card.servings)} raciones`}</span>
      </p>
      <div className="recipe-card-columns">
        <LineColumn
          heading={`Tienes (${String(have.length)})`}
          lines={have}
          isChanged={lineChanged}
        />
        <LineColumn
          heading={`Te falta (${String(missing.length)})`}
          lines={missing}
          isChanged={lineChanged}
        />
      </div>
      {(onAddMissing !== undefined || onToggleSaved !== undefined) && (
        <div className="recipe-card-actions">
          {onToggleSaved !== undefined && (
            <button type="button" aria-pressed={saved} onClick={onToggleSaved}>
              {saved ? "★ Guardada" : "☆ Guardar"}
            </button>
          )}
          {onAddMissing !== undefined && (
            <button
              type="button"
              disabled={missing.length === 0}
              onClick={() => {
                onAddMissing(missing);
              }}
            >
              🛒 Añadir lo que falta a la lista
            </button>
          )}
          {added && (
            <span role="status" className="recipe-card-added">
              Añadido a la lista
            </span>
          )}
        </div>
      )}
      <h3 id={stepsId}>Pasos</h3>
      <ol aria-labelledby={stepsId}>
        {card.steps.map((step, index) => (
          <li key={index} className={changed(highlights?.steps.has(index))}>
            {step}
          </li>
        ))}
      </ol>
      <section aria-label="Alérgenos">
        <h3>Alérgenos</h3>
        <p>
          {card.allergens.length === 0
            ? "Sin alérgenos declarados"
            : card.allergens.map((id) => ALLERGEN_LABELS[id]).join(", ")}
        </p>
        <p className="disclaimer">{DISCLAIMER}</p>
      </section>
    </article>
  );
}

function LineColumn({
  heading,
  lines,
  isChanged,
}: {
  heading: string;
  lines: readonly Line[];
  isChanged: (line: Line) => boolean;
}) {
  return (
    <section aria-label={heading} className="recipe-card-column">
      <h3>{heading}</h3>
      <ul>
        {lines.map((line, index) => (
          <li key={index} className={isChanged(line) ? "changed" : undefined}>
            {`${line.name} — ${line.quantity}`}
          </li>
        ))}
      </ul>
    </section>
  );
}
