import { Fragment, useContext, useId, useState, type SyntheticEvent } from "react";
import { checkAllergens } from "../shared/allergen-check";
import { ALLERGEN_LABELS, type AllergenId, type AllergyProfile } from "../shared/allergens";
import { PERSON_MESSAGE_MAX } from "../shared/chat-window";
import { codePointLength } from "../shared/ingredient-list";
import type { ShownRecipeCard } from "../shared/recipes";
import type { Api } from "./api";
import { RecipeCard } from "./RecipeCard";
import { UsageLimitContext } from "./usage-limit";
import { findSaved } from "./favourites";
import { FavouritesContext } from "./useFavourites";
import { AddToShoppingListContext } from "./useShoppingList";
import { useAdaptationChat, type AdaptationChat, type KeyedChatMessage } from "./useAdaptationChat";

export interface RecipeWorkbenchProps {
  api: Api;
  /** The card as chosen. Remount (a new `key`) to start a new chat from it. */
  card: ShownRecipeCard;
  /** The Allergy Profile as it is now: each turn sends the latest. */
  allergies: AllergyProfile;
}

/** The opened Recipe Card with its Adaptation Chat: side by side on desktop, stacked on mobile. */
export function RecipeWorkbench({ api, card, allergies }: RecipeWorkbenchProps) {
  const chat = useAdaptationChat(api, card, allergies);
  // A conflicting card is never shown, even after a mid-chat profile change.
  const { conflicts } = checkAllergens(chat.card, allergies);
  const addToShoppingList = useContext(AddToShoppingListContext);
  const favourites = useContext(FavouritesContext);
  /** The card whose «Te falta» lines were last added: the confirmation shows only on it. */
  const [addedFrom, setAddedFrom] = useState<ShownRecipeCard>();
  return (
    <div className="workbench">
      {conflicts.length > 0 ? (
        <div className="allergen-notice" role="alert">
          {`Esta receta ya no encaja con tu perfil de alergias: contiene ${allergenList(conflicts)}. Pídele al chat que lo cambie o elige otra receta.`}
        </div>
      ) : (
        <RecipeCard
          card={chat.card}
          highlights={chat.highlights}
          pending={chat.pending}
          onAddMissing={(missing) => {
            addToShoppingList(chat.card.name, missing);
            setAddedFrom(chat.card);
          }}
          added={addedFrom === chat.card}
          onToggleSaved={() => {
            favourites.toggle(chat.card);
          }}
          saved={findSaved(favourites.items, chat.card) !== undefined}
        />
      )}
      <AdaptationChatPanel chat={chat} />
    </div>
  );
}

/**
 * How an Allergen reads mid-sentence in the chat's copy: the lowercased label,
 * but «contiene cacahuete», as the state → UI table (#8) words it.
 */
const MID_SENTENCE: Partial<Record<AllergenId, string>> = { peanuts: "cacahuete" };

/** The Allergens mid-sentence: «cacahuete», «huevo y leche». */
function allergenList(ids: readonly AllergenId[]): string {
  const labels = ids.map((id) => MID_SENTENCE[id] ?? ALLERGEN_LABELS[id].toLowerCase());
  const last = labels.pop();
  return labels.length === 0 ? (last ?? "") : `${labels.join(", ")} y ${String(last)}`;
}

/** The app's message when an Adaptation isn't applied: the card stays as it was. */
function NotAppliedMessage({
  message,
  onRetry,
}: {
  message: Extract<KeyedChatMessage, { role: "assistant" }>;
  /** Given only on the latest entry. */
  onRetry: (() => void) | undefined;
}) {
  if (message.notApplied === "allergen") {
    const conflicts = message.conflicts ?? [];
    return (
      <p className="chat-app chat-app-danger" role="alert">
        {`No he aplicado el cambio: la nueva versión contiene ${allergenList(conflicts)}, que ${conflicts.length > 1 ? "están" : "está"} en tu perfil.`}
      </p>
    );
  }
  return (
    <p className="chat-app" role="alert">
      <span>{INCOMPLETE_CARD}</span>
      {onRetry !== undefined && (
        <>
          {" "}
          <Retry onRetry={onRetry} />
        </>
      )}
    </p>
  );
}

const STOPPED = "Detenida. La respuesta está incompleta.";
const CUT = "Se cortó la conexión. La respuesta está incompleta.";
const INCOMPLETE_CARD =
  "No he podido aplicar el cambio: la ficha nueva llegó incompleta. Prueba a pedirlo otra vez.";

function AdaptationChatPanel({ chat }: { chat: AdaptationChat }) {
  const { draft, rejected } = chat;
  const fieldId = useId();
  const messageId = useId();

  const length = codePointLength(draft);
  const overCap = length > PERSON_MESSAGE_MAX;
  const message =
    rejected?.message === draft &&
    rejected.error.field === "message" &&
    rejected.error.reason === "too_long"
      ? `El mensaje es demasiado largo (${String(length)}/${String(PERSON_MESSAGE_MAX)} caracteres). Recórtalo un poco.`
      : undefined;

  function submit(event: SyntheticEvent) {
    event.preventDefault();
    chat.send();
  }

  return (
    <section className="chat" aria-label="Adaptar la receta">
      <div role="log" aria-label="Chat de la receta" className="chat-messages">
        {chat.messages.map((entry, index) => {
          // Only the latest entry can be retried: an older Reintentar would re-send a stale turn.
          const retry =
            index === chat.messages.length - 1
              ? () => {
                  chat.retry(entry.id);
                }
              : undefined;
          return (
            <Fragment key={entry.id}>
              <Bubble message={entry} onRetry={retry} />
              {entry.role === "assistant" && entry.notApplied !== undefined && (
                <NotAppliedMessage message={entry} onRetry={retry} />
              )}
            </Fragment>
          );
        })}
      </div>
      <form className="chat-form" onSubmit={submit} noValidate>
        <label htmlFor={fieldId} className="visually-hidden">
          Tu mensaje
        </label>
        <textarea
          id={fieldId}
          value={draft}
          onChange={(event) => {
            chat.setDraft(event.target.value);
          }}
          rows={2}
          placeholder="«sin horno», «para 6 personas», «¿puedo congelarla?»…"
          aria-invalid={overCap || message !== undefined}
          aria-describedby={message === undefined ? undefined : messageId}
        />
        <span className={overCap ? "counter over-cap" : "counter"} aria-live="polite">
          {`${String(length)}/${String(PERSON_MESSAGE_MAX)}`}
        </span>
        {message !== undefined && (
          <p id={messageId} className="field-message">
            {message}
          </p>
        )}
        {chat.streaming ? (
          <button
            type="button"
            onClick={() => {
              chat.stop();
            }}
          >
            ■ Detener
          </button>
        ) : (
          <button type="submit" disabled={chat.limited}>
            Enviar
          </button>
        )}
      </form>
    </section>
  );
}

/** One chat message, always as plain text: line breaks kept, never Markdown or HTML. */
function Bubble({ message, onRetry }: { message: KeyedChatMessage; onRetry?: () => void }) {
  switch (message.role) {
    case "person":
      return <div className="chat-bubble chat-person">{message.text}</div>;
    case "app":
      return (
        <div className="chat-app">
          <p>{message.text}</p>
          {message.retry === true && onRetry !== undefined && <Retry onRetry={onRetry} />}
        </div>
      );
    case "assistant": {
      const incomplete = message.status === "stopped" || message.status === "cut";
      // A failed reply's text stays dashed; the app message after it says why.
      const dashed = incomplete || message.status === "failed";
      return (
        <div
          className={
            dashed ? "chat-bubble chat-assistant chat-incomplete" : "chat-bubble chat-assistant"
          }
        >
          <p className="chat-text">
            {message.text}
            {message.status === "streaming" && (
              <span className="chat-caret" aria-hidden="true">
                ▍
              </span>
            )}
          </p>
          {incomplete && (
            <p className="chat-incomplete-note">
              <span>{message.status === "stopped" ? STOPPED : CUT}</span>
              {onRetry !== undefined && (
                <>
                  {" "}
                  <Retry onRetry={onRetry} />
                </>
              )}
            </p>
          )}
        </div>
      );
    }
  }
}

/** Disabled, as Enviar is, while our usage limit is hit. */
function Retry({ onRetry }: { onRetry: () => void }) {
  const { active } = useContext(UsageLimitContext);
  return (
    <button type="button" onClick={onRetry} disabled={active !== undefined}>
      Reintentar
    </button>
  );
}
