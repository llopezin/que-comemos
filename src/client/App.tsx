import { useEffect, useId, useRef, useState } from "react";
import { codePointLength, INGREDIENT_LIST_MAX, isBlank } from "../shared/ingredient-list";
import { AllergyProfileChecklist } from "./AllergyProfileChecklist";
import { AllergyProfileChip } from "./AllergyProfileChip";
import { AllergyPrompt } from "./AllergyPrompt";
import { isPromptDone, markPromptDone } from "./allergy-profile-storage";
import type { Api, HealthStatus } from "./api";
import { IngredientListForm } from "./IngredientListForm";
import type { ShownRecipeCard } from "../shared/recipes";
import { FavouritesPanel } from "./FavouritesPanel";
import { PanelChip } from "./PanelChip";
import { ProposalsView } from "./ProposalsView";
import { RecipeWorkbench } from "./RecipeWorkbench";
import { ShoppingListPanel } from "./ShoppingListPanel";
import { useAllergyProfile } from "./useAllergyProfile";
import {
  later,
  usageLimitCopy,
  UsageLimitContext,
  useUntil,
  type ActiveUsageLimit,
  type UsageLimit,
} from "./usage-limit";
import { useProposals, type ProposalsState } from "./useProposals";
import { FavouritesContext, useFavourites } from "./useFavourites";
import { AddToShoppingListContext, useShoppingList } from "./useShoppingList";

/** The side panel open beside the main area, if any: one at a time. */
type SidePanel = "shopping" | "favourites";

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
  const listField = useRef<HTMLTextAreaElement>(null);
  /** The usage limit a chat turn hit, if one did. */
  const [chatLimit, setChatLimit] = useState<ActiveUsageLimit>();
  const activeLimit = useUntil(later(proposalsLimit(proposals.state), chatLimit));
  const limited = activeLimit !== undefined;
  const usageLimit: UsageLimit = { active: activeLimit, reportChatLimit: setChatLimit };
  const allergyProfile = useAllergyProfile();
  const allergies = allergyProfile.profile;
  const profileSectionId = useId();
  const [profileDrawerOpen, setProfileDrawerOpen] = useState(false);
  const [allergyPromptShown, setAllergyPromptShown] = useState(() => !isPromptDone());
  /** Proponer was pressed before «¿Tienes alguna alergia?» was answered: sent once it is. */
  const [proposalHeld, setProposalHeld] = useState(false);
  const profileSection = useRef<HTMLElement>(null);
  const shoppingList = useShoppingList();
  const shoppingListId = useId();
  const favourites = useFavourites();
  const favouritesId = useId();
  /** The Favourite shown in the main area instead of the proposals, which are kept. */
  const [openedFavourite, setOpenedFavourite] = useState<OpenedFavourite>();
  const [openPanel, setOpenPanel] = useState<SidePanel>();
  /** Set by «Sí»: focus the first entry once the drawer has rendered open. */
  const focusProfileOnOpen = useRef(false);

  useEffect(() => {
    if (!profileDrawerOpen || !focusProfileOnOpen.current) return;
    focusProfileOnOpen.current = false;
    profileSection.current?.querySelector("input")?.focus();
  }, [profileDrawerOpen]);

  function closeAllergyPrompt() {
    markPromptDone();
    setAllergyPromptShown(false);
  }

  /** Proponer. The first proposal waits for «¿Tienes alguna alergia?» to be answered or skipped. */
  const heldOnProfile = proposalHeld && !allergyPromptShown;

  function propose() {
    if (isBlank(ingredients)) {
      setEmptyListTried(true);
      return;
    }
    setEmptyListTried(false);
    if (allergyPromptShown) {
      setProposalHeld(true);
      return;
    }
    send();
  }

  /** Sends the list and profile as they are now. */
  function send() {
    setProposalHeld(false);
    if (isBlank(ingredients)) return;
    setOpenedFavourite(undefined);
    setSentIngredients(ingredients);
    proposals.propose({ ingredients, allergies });
  }

  /** «No tengo» or «Ahora no»: a held proposal goes out with the profile as it is. */
  function skipAllergyPrompt() {
    closeAllergyPrompt();
    if (proposalHeld) send();
  }

  /** Closing the profile after «Sí» saves it: a held proposal goes out with it. */
  function closeProfileDrawer() {
    setProfileDrawerOpen(false);
    if (heldOnProfile) send();
  }

  function togglePanel(panel: SidePanel) {
    if (openPanel === panel) {
      setOpenPanel(undefined);
      return;
    }
    if (profileDrawerOpen) closeProfileDrawer();
    setOpenPanel(panel);
  }

  return (
    <div className={openPanel === undefined ? "mesa" : "mesa mesa-panel-open"}>
      <header className="mesa-header">
        <h1>¿Qué cocino con esto?</h1>
        <AllergyProfileChip
          profile={allergies}
          controls={profileSectionId}
          drawerOpen={profileDrawerOpen}
          onToggleDrawer={() => {
            if (profileDrawerOpen) closeProfileDrawer();
            else {
              setOpenPanel(undefined);
              setProfileDrawerOpen(true);
            }
          }}
        />
        <PanelChip
          label={`🛒 Lista (${String(shoppingList.items.filter((item) => !item.checked).length)})`}
          controls={shoppingListId}
          open={openPanel === "shopping"}
          onToggle={() => {
            togglePanel("shopping");
          }}
        />
        <PanelChip
          label={`☆ Favoritas (${String(favourites.items.length)})`}
          controls={favouritesId}
          open={openPanel === "favourites"}
          onToggle={() => {
            togglePanel("favourites");
          }}
        />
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
            fieldRef={listField}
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
        <section
          ref={profileSection}
          id={profileSectionId}
          aria-labelledby="allergy-profile-heading"
          className={profileDrawerOpen ? "allergy-drawer drawer-open" : "allergy-drawer"}
        >
          <h2 id="allergy-profile-heading">Alergias e intolerancias</h2>
          <AllergyProfileChecklist profile={allergies} onToggle={allergyProfile.toggle} />
          <p className="allergy-note">
            No podemos tener en cuenta otras alergias. Revisa siempre las etiquetas.
          </p>
          <p className="allergy-note">
            Tu perfil se guarda solo en este navegador. Si borras los datos del sitio, se perderá.
          </p>
          {/* While the first proposal waits on the profile, this is its save: shown at every width. */}
          <button
            type="button"
            className={heldOnProfile ? "drawer-close drawer-close-held" : "drawer-close"}
            onClick={closeProfileDrawer}
          >
            {heldOnProfile ? "Listo, proponer" : "Listo"}
          </button>
        </section>
      </aside>
      <main className="mesa-main">
        {serverHealth === "unreachable" && (
          <p role="alert" className="server-unreachable">
            No podemos conectar con el servidor. Prueba a recargar la página.
          </p>
        )}
        {activeLimit !== undefined && (
          <p role="alert" className="banner banner-amber">
            {usageLimitCopy(activeLimit)}
          </p>
        )}
        {allergyPromptShown && (
          <AllergyPrompt
            held={proposalHeld}
            onYes={() => {
              closeAllergyPrompt();
              focusProfileOnOpen.current = true;
              setOpenPanel(undefined);
              setProfileDrawerOpen(true);
            }}
            onDismiss={skipAllergyPrompt}
          />
        )}
        <UsageLimitContext value={usageLimit}>
          <AddToShoppingListContext value={shoppingList.add}>
            <FavouritesContext value={favourites}>
              {openedFavourite !== undefined && (
                <section aria-label="Favorita" className="favourite-view">
                  <button
                    type="button"
                    className="proposal-back"
                    onClick={() => {
                      setOpenedFavourite(undefined);
                    }}
                  >
                    Volver
                  </button>
                  <RecipeWorkbench
                    key={openedFavourite.key}
                    api={api}
                    card={openedFavourite.card}
                    allergies={allergies}
                  />
                </section>
              )}
              {/* Kept mounted while a Favourite is open, so «Volver» finds them as they were. */}
              <div hidden={openedFavourite !== undefined}>
                <ProposalsView
                  state={proposals.state}
                  onStop={() => {
                    proposals.stop();
                  }}
                  onRetry={propose}
                  onEditList={() => {
                    listField.current?.focus();
                  }}
                  api={api}
                  allergies={allergies}
                />
              </div>
            </FavouritesContext>
          </AddToShoppingListContext>
        </UsageLimitContext>
      </main>
      <ShoppingListPanel
        id={shoppingListId}
        open={openPanel === "shopping"}
        list={shoppingList}
        onClose={() => {
          setOpenPanel(undefined);
        }}
      />
      <FavouritesPanel
        id={favouritesId}
        open={openPanel === "favourites"}
        favourites={favourites}
        allergies={allergies}
        onOpen={(favourite) => {
          // A snapshot of the snapshot: removing the Favourite leaves the view open.
          setOpenedFavourite((opened) => ({
            card: favourite.card,
            key: (opened?.key ?? 0) + 1,
          }));
          setOpenPanel(undefined);
        }}
        onClose={() => {
          setOpenPanel(undefined);
        }}
      />
    </div>
  );
}

/** A Favourite open in the main area. A new `key` starts a new Adaptation Chat. */
interface OpenedFavourite {
  card: ShownRecipeCard;
  key: number;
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

/** The usage limit the last proposals request hit, if it did. */
function proposalsLimit(state: ProposalsState): ActiveUsageLimit | undefined {
  if (state.status !== "settled" || state.outcome.type !== "usage_limit") return undefined;
  const { scope, resetAt } = state.outcome;
  return { scope, resetAt };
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
