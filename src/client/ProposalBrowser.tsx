import { useId, useState } from "react";
import type { ShownRecipeCard } from "../shared/recipes";
import { MiniCard } from "./MiniCard";
import { DISCLAIMER, RecipeCard } from "./RecipeCard";

/**
 * The proposals as a grid of mini-cards; choosing one opens its full Recipe
 * Card, with a tab row to switch between the proposals. A new result remounts
 * this, so it always opens on the grid.
 */
export function ProposalBrowser({ cards }: { cards: readonly ShownRecipeCard[] }) {
  const [open, setOpen] = useState<number>();
  const idPrefix = useId();
  const tabId = (index: number) => `${idPrefix}-tab-${String(index)}`;
  const openCard = open === undefined ? undefined : cards[open];

  if (open === undefined || openCard === undefined) {
    return (
      <>
        <p className="disclaimer">{DISCLAIMER}</p>
        <ul className="proposal-grid" aria-label="Propuestas">
          {cards.map((card, index) => (
            <li key={`${String(index)}-${card.name}`}>
              <MiniCard
                card={card}
                onOpen={() => {
                  setOpen(index);
                }}
              />
            </li>
          ))}
        </ul>
      </>
    );
  }

  return (
    <>
      <div className="proposal-tabs-row">
        <button
          type="button"
          className="proposal-back"
          onClick={() => {
            setOpen(undefined);
          }}
        >
          Ver todas las propuestas
        </button>
        {/* Adaptation Chat adds its new-chat warning to switching tabs. */}
        <div role="tablist" aria-label="Propuestas" className="proposal-tabs">
          {cards.map((card, index) => (
            <button
              key={`${String(index)}-${card.name}`}
              type="button"
              role="tab"
              id={tabId(index)}
              aria-selected={index === open}
              aria-controls={`${idPrefix}-panel`}
              tabIndex={index === open ? 0 : -1}
              onClick={() => {
                setOpen(index);
              }}
            >
              {card.name}
            </button>
          ))}
        </div>
      </div>
      <div role="tabpanel" id={`${idPrefix}-panel`} aria-labelledby={tabId(open)}>
        <RecipeCard card={openCard} />
      </div>
    </>
  );
}
