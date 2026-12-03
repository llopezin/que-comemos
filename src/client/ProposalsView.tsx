import type { ShownRecipeCard } from "../shared/recipes";
import type { ProposalsOutcome } from "./api";
import { MiniCard } from "./MiniCard";
import type { ProposalsState } from "./useProposals";

export interface ProposalsViewProps {
  state: ProposalsState;
  /** Detener. */
  onStop: () => void;
}

/** The main area's proposals: what the last request ended in. */
export function ProposalsView({ state, onStop }: ProposalsViewProps) {
  switch (state.status) {
    case "idle":
      return null;
    case "loading":
      return (
        <section aria-busy="true" aria-label="Buscando recetas">
          <p>Buscando recetas…</p>
          <button type="button" onClick={onStop}>
            Detener
          </button>
        </section>
      );
    case "settled":
      return <Outcome outcome={state.outcome} />;
  }
}

function Outcome({ outcome }: { outcome: ProposalsOutcome }) {
  switch (outcome.type) {
    case "result":
      return <ProposalGrid cards={outcome.cards} />;
    // validation: shown in the sidebar, under the Ingredient List.
    // aborted: Detener returns to idle with no banner.
    // The rest each get their own state or banner in a later ticket.
    case "validation":
    case "aborted":
    case "no_safe_recipes":
    case "error":
    case "usage_limit":
    case "unavailable":
    case "cut":
    case "network":
      return null;
  }
}

function ProposalGrid({ cards }: { cards: readonly ShownRecipeCard[] }) {
  return (
    <ul className="proposal-grid" aria-label="Propuestas">
      {cards.map((card, index) => (
        <li key={`${String(index)}-${card.name}`}>
          <MiniCard card={card} />
        </li>
      ))}
    </ul>
  );
}
