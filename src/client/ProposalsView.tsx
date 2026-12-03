import type { ProposalsOutcome } from "./api";
import { ProposalBrowser } from "./ProposalBrowser";
import type { ProposalsState } from "./useProposals";

/** The main area's proposals: what the last request ended in. */
export function ProposalsView({ state }: { state: ProposalsState }) {
  switch (state.status) {
    case "idle":
      return null;
    case "loading":
      // Skeleton mini-cards, the elapsed counter and Detener land here.
      return <p aria-busy="true">Buscando recetas…</p>;
    case "settled":
      return <Outcome outcome={state.outcome} />;
  }
}

function Outcome({ outcome }: { outcome: ProposalsOutcome }) {
  switch (outcome.type) {
    case "result":
      return <ProposalBrowser cards={outcome.cards} />;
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
