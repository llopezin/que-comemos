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
  /** The empty state's action: takes the Person back to the Ingredient List. */
  onEditList: () => void;
}

/** The main area's proposals: what the last request ended in. */
export function ProposalsView({ state, onStop, onRetry, onEditList }: ProposalsViewProps) {
  switch (state.status) {
    case "idle":
      return null;
    case "loading":
      return <Loading key={state.request} onStop={onStop} />;
    case "settled":
      return <Outcome outcome={state.outcome} onRetry={onRetry} onEditList={onEditList} />;
  }
}

function Outcome({
  outcome,
  onRetry,
  onEditList,
}: {
  outcome: ProposalsOutcome;
  onRetry: () => void;
  onEditList: () => void;
}) {
  switch (outcome.type) {
    case "result":
      return (
        <>
          {outcome.discarded > 0 && <DiscardNotice discarded={outcome.discarded} />}
          <ProposalBrowser cards={outcome.cards} />
        </>
      );
    case "no_safe_recipes":
      return <NoSafeRecipes onEditList={onEditList} />;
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
    case "usage_limit":
      return null;
  }
}

/** The discreet line saying how many cards the Allergen Check dropped. */
function DiscardNotice({ discarded }: { discarded: number }) {
  return (
    <p className="discard-notice">
      {discarded === 1
        ? "Hemos descartado 1 receta que no encajaba con tu perfil de alergias."
        : `Hemos descartado ${String(discarded)} recetas que no encajaban con tu perfil de alergias.`}
    </p>
  );
}

/** Nothing safe was left after the regeneration. */
function NoSafeRecipes({ onEditList }: { onEditList: () => void }) {
  return (
    <section className="empty-state">
      <p>No hemos encontrado recetas seguras con estos ingredientes para tu perfil.</p>
      <button type="button" onClick={onEditList}>
        Editar la lista
      </button>
    </section>
  );
}
