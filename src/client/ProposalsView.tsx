import type { ProposalsOutcome } from "./api";
import { FailureBanner } from "./FailureBanner";
import { Loading } from "./Loading";
import { ProposalBrowser } from "./ProposalBrowser";
import type { ProposalsState } from "./useProposals";

export interface ProposalsViewProps {
  state: ProposalsState;
  /** Detener. */
  onStop: () => void;
  /** Sends the current list again. */
  onRetry: () => void;
}

/** The main area's proposals: what the last request ended in. */
export function ProposalsView({ state, onStop, onRetry }: ProposalsViewProps) {
  switch (state.status) {
    case "idle":
      return null;
    case "loading":
      return <Loading key={state.request} onStop={onStop} />;
    case "settled":
      return <Outcome outcome={state.outcome} onRetry={onRetry} />;
  }
}

function Outcome({ outcome, onRetry }: { outcome: ProposalsOutcome; onRetry: () => void }) {
  switch (outcome.type) {
    case "result":
      return <ProposalBrowser cards={outcome.cards} />;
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
