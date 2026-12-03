import { useEffect, useRef, useState } from "react";
import type { ProfileEntryId } from "../shared/allergens";
import { codePointLength, INGREDIENT_LIST_MAX, isBlank } from "../shared/ingredient-list";
import type { Api, HealthStatus } from "./api";
import { IngredientListForm } from "./IngredientListForm";
import { ProposalsView } from "./ProposalsView";
import { useProposals, type ProposalsState } from "./useProposals";

/** The Allergy Profile until the profile checklist lands. */
const NO_ALLERGIES: readonly ProfileEntryId[] = [];

export interface AppProps {
  api: Api;
}

/** The "Mesa de trabajo": header, sidebar (Ingredient List, Allergy Profile) and main area. */
export function App({ api }: AppProps) {
  const serverHealth = useServerHealth(api);
  const [ingredients, setIngredients] = useState("");
  const [emptyListTried, setEmptyListTried] = useState(false);
  /** The list as last sent: the server's answer about it is shown only until it changes. */
  const [sentIngredients, setSentIngredients] = useState<string>();
  const proposals = useProposals(api);
  const allergies = NO_ALLERGIES;
  const limited = useUntil(usageLimitResetAt(proposals.state));

  function propose() {
    if (isBlank(ingredients)) {
      setEmptyListTried(true);
      return;
    }
    setEmptyListTried(false);
    setSentIngredients(ingredients);
    proposals.propose({ ingredients, allergies });
  }

  return (
    <div className="mesa">
      <header className="mesa-header">
        <h1>¿Qué cocino con esto?</h1>
        {/* The Allergy Profile chip lands here. */}
        <div className="mesa-profile-chip" />
      </header>
      <aside className="mesa-sidebar">
        <section aria-labelledby="ingredient-list-heading">
          <h2 id="ingredient-list-heading">Lo que tienes</h2>
          <IngredientListForm
            value={ingredients}
            onChange={(value) => {
              setIngredients(value);
              setEmptyListTried(false);
            }}
            onSubmit={propose}
            submitDisabled={limited}
            message={
              emptyListTried
                ? EMPTY_LIST
                : ingredients === sentIngredients
                  ? tooLongMessage(proposals.state, ingredients)
                  : undefined
            }
          />
        </section>
        <section aria-labelledby="allergy-profile-heading">
          <h2 id="allergy-profile-heading">Alergias e intolerancias</h2>
        </section>
      </aside>
      <main className="mesa-main">
        {serverHealth === "unreachable" && (
          <p role="alert" className="server-unreachable">
            No podemos conectar con el servidor. Prueba a recargar la página.
          </p>
        )}
        {limited && (
          <p role="alert" className="banner banner-amber">
            Demasiadas peticiones seguidas; espera unos minutos.
          </p>
        )}
        <ProposalsView state={proposals.state} onRetry={propose} />
      </main>
    </div>
  );
}

const EMPTY_LIST = "Escribe al menos un ingrediente.";

/** The server's too-long answer about the list that was sent. */
function tooLongMessage(state: ProposalsState, ingredients: string): string | undefined {
  if (state.status !== "settled" || state.outcome.type !== "validation") return undefined;
  const { error } = state.outcome;
  if (error.field !== "ingredients" || error.reason !== "too_long") return undefined;
  const length = codePointLength(ingredients);
  return `La lista es demasiado larga (${String(length)}/${String(INGREDIENT_LIST_MAX)} caracteres). Recórtala un poco.`;
}

/** When our usage limit lets the Person propose again, if the last request hit it. */
function usageLimitResetAt(state: ProposalsState): string | undefined {
  return state.status === "settled" && state.outcome.type === "usage_limit"
    ? state.outcome.resetAt
    : undefined;
}

/** Whether the clock is still before `until` (an ISO time). Re-renders when it passes. */
function useUntil(until: string | undefined): boolean {
  /** The last `until` the clock has passed. */
  const [passed, setPassed] = useState<string>();

  useEffect(() => {
    if (until === undefined) return;
    const timer = setTimeout(
      () => {
        setPassed(until);
      },
      Math.max(0, Date.parse(until) - Date.now()),
    );
    return () => {
      clearTimeout(timer);
    };
  }, [until]);

  return until !== undefined && passed !== until;
}

/**
 * Checks the server once on load. The promise is kept in a ref so StrictMode's
 * second effect run reuses it instead of sending another request.
 */
function useServerHealth(api: Api): HealthStatus | "checking" {
  const check = useRef<Promise<HealthStatus>>(undefined);
  const [status, setStatus] = useState<HealthStatus | "checking">("checking");

  useEffect(() => {
    check.current ??= api.checkHealth();
    let active = true;
    void check.current.then((result) => {
      if (active) setStatus(result);
    });
    return () => {
      active = false;
    };
  }, [api]);

  return status;
}
