import type { ProposalsOutcome } from "./api";
import { Loading } from "./Loading";
import { ProposalBrowser } from "./ProposalBrowser";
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
      return <Loading key={state.request} onStop={onStop} />;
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
