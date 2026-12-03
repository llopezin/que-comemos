import { useId, type SyntheticEvent } from "react";
import type { AllergyProfile } from "../shared/allergens";
import { PERSON_MESSAGE_MAX } from "../shared/chat-window";
import { codePointLength } from "../shared/ingredient-list";
import type { ShownRecipeCard } from "../shared/recipes";
import type { Api } from "./api";
import { RecipeCard } from "./RecipeCard";
import { useAdaptationChat, type AdaptationChat, type ThreadMessage } from "./useAdaptationChat";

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
  return (
    <div className="workbench">
      <RecipeCard card={chat.card} />
      <AdaptationChatPanel chat={chat} />
    </div>
  );
}

const STOPPED = "Detenida. La respuesta está incompleta.";
const CUT = "Se cortó la conexión. La respuesta está incompleta.";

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
      <div role="log" aria-label="Chat de la receta" className="chat-thread">
        {chat.thread.map((entry, index) => (
          <Bubble
            key={entry.id}
            message={entry}
            // Only the latest turn can be retried.
            onRetry={
              index === chat.thread.length - 1
                ? () => {
                    chat.retry(entry.id);
                  }
                : undefined
            }
          />
        ))}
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

/** One thread message, always as plain text: line breaks kept, never Markdown or HTML. */
function Bubble({ message, onRetry }: { message: ThreadMessage; onRetry?: () => void }) {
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

function Retry({ onRetry }: { onRetry: () => void }) {
  return (
    <button type="button" onClick={onRetry}>
      Reintentar
    </button>
  );
}
