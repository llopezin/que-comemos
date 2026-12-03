import { useId } from "react";
import { ALLERGEN_LABELS } from "../shared/allergens";
import { splitHaveMissing } from "../shared/have-missing";
import type { ShownRecipeCard } from "../shared/recipes";

export const DISCLAIMER = "Información orientativa. Revisa siempre las etiquetas de los productos.";

type Line = ShownRecipeCard["ingredients"][number];

/** The full Recipe Card: Have / Missing columns, numbered steps, allergens and the disclaimer. */
export function RecipeCard({ card }: { card: ShownRecipeCard }) {
  const { have, missing } = splitHaveMissing(card.ingredients);
  const stepsId = useId();
  return (
    <article className="recipe-card">
      <h2>{card.name}</h2>
      <p className="recipe-card-meta">
        <span>{`${String(card.minutes)} min`}</span>
        <span>{`${String(card.servings)} raciones`}</span>
      </p>
      <div className="recipe-card-columns">
        <LineColumn heading={`Tienes (${String(have.length)})`} lines={have} />
        <LineColumn heading={`Te falta (${String(missing.length)})`} lines={missing} />
      </div>
      <h3 id={stepsId}>Pasos</h3>
      <ol aria-labelledby={stepsId}>
        {card.steps.map((step, index) => (
          <li key={index}>{step}</li>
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

function LineColumn({ heading, lines }: { heading: string; lines: readonly Line[] }) {
  return (
    <section aria-label={heading} className="recipe-card-column">
      <h3>{heading}</h3>
      <ul>
        {lines.map((line, index) => (
          <li key={index}>{`${line.name} — ${line.quantity}`}</li>
        ))}
      </ul>
    </section>
  );
}
