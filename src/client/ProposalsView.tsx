import type { ShownRecipeCard } from "../shared/recipes";
import type { ProposalsOutcome } from "./api";
import { FailureBanner } from "./FailureBanner";
import { MiniCard } from "./MiniCard";
import type { ProposalsState } from "./useProposals";

/** The main area's proposals: what the last request ended in. */
export function ProposalsView({
  state,
  onRetry,
}: {
  state: ProposalsState;
  /** Sends the current list again. */
  onRetry: () => void;
}) {
  switch (state.status) {
    case "idle":
      return null;
    case "loading":
      // Skeleton mini-cards, the elapsed counter and Detener land here.
      return <p aria-busy="true">Buscando recetas…</p>;
    case "settled":
      return <Outcome outcome={state.outcome} onRetry={onRetry} />;
  }
}

function Outcome({ outcome, onRetry }: { outcome: ProposalsOutcome; onRetry: () => void }) {
  switch (outcome.type) {
    case "result":
      return <ProposalGrid cards={outcome.cards} />;
    case "error":
    case "unavailable":
    case "cut":
    case "network":
      return <FailureBanner failure={outcome} onRetry={onRetry} />;
    // validation: shown in the sidebar, under the Ingredient List.
    // aborted: Detener returns to idle with no banner.
    // The rest each get their own state or banner in a later ticket.
    case "validation":
    case "aborted":
    case "no_safe_recipes":
    case "usage_limit":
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
