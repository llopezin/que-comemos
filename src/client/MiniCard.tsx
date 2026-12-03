import { ALLERGEN_LABELS } from "../shared/allergens";
import { splitHaveMissing } from "../shared/have-missing";
import type { ShownRecipeCard } from "../shared/recipes";

/** A proposal at a glance: name, time, servings, «Te falta: …» and allergens. */
export function MiniCard({ card, onOpen }: { card: ShownRecipeCard; onOpen: () => void }) {
  const { missing } = splitHaveMissing(card.ingredients);
  return (
    <article className="mini-card">
      <h3>
        <button type="button" className="mini-card-open" onClick={onOpen}>
          {card.name}
        </button>
      </h3>
      <p className="mini-card-meta">
        <span>{`${String(card.minutes)} min`}</span>
        <span>{`${String(card.servings)} raciones`}</span>
      </p>
      <p>
        {missing.length === 0
          ? "No te falta nada"
          : `Te falta: ${missing.map((line) => line.name).join(", ")}`}
      </p>
      <p>
        {card.allergens.length === 0
          ? "Sin alérgenos declarados"
          : `Alérgenos: ${card.allergens.map((id) => ALLERGEN_LABELS[id]).join(", ")}`}
      </p>
    </article>
  );
}
