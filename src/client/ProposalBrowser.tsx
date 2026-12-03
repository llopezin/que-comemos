import { useId, useState } from "react";
import type { AllergyProfile } from "../shared/allergens";
import type { ShownRecipeCard } from "../shared/recipes";
import type { Api } from "./api";
import { MiniCard } from "./MiniCard";
import { DISCLAIMER } from "./RecipeCard";
import { RecipeWorkbench } from "./RecipeWorkbench";

export interface ProposalBrowserProps {
  cards: readonly ShownRecipeCard[];
  api: Api;
  /** The Allergy Profile as it is now, for the Adaptation Chat. */
  allergies: AllergyProfile;
}

/** The tab row's warning: switching recipe starts a new Adaptation Chat. */
export const NEW_CHAT_WARNING = "Cambiar de receta empieza un chat nuevo.";

/**
 * The proposals as a grid of mini-cards; choosing one opens its full Recipe
 * Card and its Adaptation Chat, with a tab row to switch between the
 * proposals. A new result remounts this, so it always opens on the grid.
 * Choosing a recipe, or switching tab, starts a new chat from the original card.
 */
export function ProposalBrowser({ cards, api, allergies }: ProposalBrowserProps) {
  const [open, setOpenIndex] = useState<number>();
  /** Bumped on every choice, so the chat remounts empty. */
  const [chatSession, setChatSession] = useState(0);
  const setOpen = (index: number | undefined) => {
    if (index !== undefined && index === open) return;
    setOpenIndex(index);
    setChatSession((session) => session + 1);
  };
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
        <div
          role="tablist"
          aria-label="Propuestas"
          className="proposal-tabs"
          title={NEW_CHAT_WARNING}
        >
          {cards.map((card, index) => (
            <button
              key={`${String(index)}-${card.name}`}
              type="button"
              role="tab"
              id={tabId(index)}
              aria-selected={index === open}
              aria-controls={`${idPrefix}-panel`}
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
        <RecipeWorkbench key={chatSession} api={api} card={openCard} allergies={allergies} />
      </div>
    </>
  );
}
