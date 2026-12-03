import { useCallback, useContext, useEffect, useRef, useState } from "react";
import type { AllergyProfile } from "../shared/allergens";
import { isBlank } from "../shared/ingredient-list";
import type { ShownRecipeCard } from "../shared/recipes";
import type { AdaptationsValidationError } from "../shared/adaptations";
import type { Api } from "./api";
import { diffCards, type CardDiff } from "./card-diff";
import { failureMessage, REJECTED } from "./chat-failures";
import { buildChatWindow, type ChatMessage } from "./chat-messages";
import { UsageLimitContext } from "./usage-limit";

/** A chat message with a stable id, for keys and updates. */
export type KeyedChatMessage = ChatMessage & { id: number };

export interface AdaptationChat {
  /** The card as it stands now: the original until an Adaptation replaces it. */
  card: ShownRecipeCard;
  /** A new card is on its way (`card_pending`): the card is dimmed. */
  pending: boolean;
  /** What the last Adaptation changed, highlighted until the next message is sent. */
  highlights: CardDiff | undefined;
  messages: readonly KeyedChatMessage[];
  /** A reply is streaming: Enviar is «■ Detener». */
  streaming: boolean;
  /** Our usage limit is hit: Enviar is disabled until `resetAt`. */
  limited: boolean;
  /** The message field's text. Kept when a turn is refused with a 400. */
  draft: string;
  setDraft(draft: string): void;
  /**
   * Enviar: sends the draft as a new turn and clears the field. A blank draft
   * isn't sent. A failed turn puts its message back in the field, if still empty.
   */
  send(): void;
  /** Detener: aborts the reply in flight and keeps its text, marked stopped. */
  stop(): void;
  /** Reintentar on an incomplete reply or a failure: re-sends the message it answered. */
  retry(replyId: number): void;
  /** The server's 400 on the last turn, with the message it refused (now back in the field). */
  rejected: { message: string; error: AdaptationsValidationError } | undefined;
}

/**
 * One Adaptation Chat for one opened Recipe Card. Each turn sends the current
 * card, the latest Allergy Profile and the window built from the messages.
 * Remount it (a new `key`) to start a new chat from the original card.
 */
export function useAdaptationChat(
  api: Api,
  original: ShownRecipeCard,
  allergies: AllergyProfile,
): AdaptationChat {
  const [card, setCard] = useState(original);
  const [draft, setDraft] = useState("");
  const [messages, setMessages] = useState<readonly KeyedChatMessage[]>([]);
  const [rejected, setRejected] = useState<AdaptationChat["rejected"]>();
  const [pending, setPending] = useState(false);
  const [highlights, setHighlights] = useState<CardDiff>();
  const { active: activeLimit, reportChatLimit } = useContext(UsageLimitContext);
  const limited = activeLimit !== undefined;
  const current = useRef<{ controller: AbortController; replyId: number }>(undefined);
  const nextId = useRef(0);
  const newId = () => ++nextId.current;

  // Leaving the card (another recipe, the grid) abandons the reply in flight.
  useEffect(
    () => () => {
      current.current?.controller.abort();
      current.current = undefined;
    },
    [],
  );

  const updateReply = useCallback(
    (
      replyId: number,
      update: (reply: Extract<KeyedChatMessage, { role: "assistant" }>) => KeyedChatMessage,
    ) => {
      setMessages((prev) =>
        prev.map((message) =>
          message.id === replyId && message.role === "assistant" ? update(message) : message,
        ),
      );
    },
    [],
  );

  /**
   * Runs one turn. `before` holds the messages before the message being answered;
   * `base` holds the messages the reply is appended to; `addedId` is the person
   * message this turn added, if any.
   */
  function run(
    message: string,
    before: readonly KeyedChatMessage[],
    base: readonly KeyedChatMessage[],
    addedId?: number,
  ) {
    const controller = new AbortController();
    const replyId = newId();
    current.current = { controller, replyId };
    setRejected(undefined);
    setHighlights(undefined);
    setPending(false);
    setMessages([...base, { id: replyId, role: "assistant", text: "", status: "streaming" }]);
    const isCurrent = () => current.current?.controller === controller;
    /** The reply's text so far. */
    let replyText = "";
    /** The typed message is kept: back in the field, unless the Person typed another. */
    const keepMessage = () => {
      setDraft((typed) => (typed === "" ? message : typed));
    };
    /** The turn ends in an app message; the reply's text, if any, stays as failed. */
    const failWith = (app: Extract<ChatMessage, { role: "app" }>) => {
      const appId = newId();
      setMessages((prev) => [
        ...prev.flatMap((m): KeyedChatMessage[] => {
          if (m.id !== replyId || m.role !== "assistant") return [m];
          return replyText === "" ? [] : [{ ...m, status: "failed" }];
        }),
        { ...app, id: appId },
      ]);
    };

    void api
      .adaptRecipe(
        { card, allergies, window: buildChatWindow(before), message },
        controller.signal,
        (event) => {
          if (!isCurrent()) return;
          if (event.type === "card_pending") {
            setPending(true);
            return;
          }
          replyText += event.delta;
          updateReply(replyId, (reply) => ({ ...reply, text: reply.text + event.delta }));
        },
      )
      .then((outcome) => {
        if (!isCurrent()) return;
        current.current = undefined;
        // Whatever the outcome, the card is no longer on its way.
        setPending(false);
        switch (outcome.type) {
          case "text_only":
            updateReply(replyId, (reply) => ({ ...reply, status: "complete" }));
            return;
          case "card":
            setHighlights(diffCards(card, outcome.card));
            setCard(outcome.card);
            updateReply(replyId, (reply) => ({ ...reply, status: "complete" }));
            return;
          case "not_applied":
            updateReply(replyId, (reply) => ({
              ...reply,
              status: "complete",
              notApplied: outcome.reason,
              ...(outcome.reason === "allergen" && { conflicts: outcome.allergens }),
            }));
            return;
          case "validation":
            if (outcome.error.field !== "message") {
              // Not the Person's doing: say so in the chat, and keep the message.
              failWith(REJECTED);
              setDraft(message);
              return;
            }
            // The turn never happened: take it out, and give the message back.
            setMessages((prev) => prev.filter((m) => m.id !== replyId && m.id !== addedId));
            setRejected({ message, error: outcome.error });
            setDraft(message);
            return;
          case "aborted":
            updateReply(replyId, (reply) => ({ ...reply, status: "stopped" }));
            return;
          case "usage_limit":
            // The turn never happened: the amber banner says why.
            setMessages((prev) => prev.filter((m) => m.id !== replyId && m.id !== addedId));
            keepMessage();
            reportChatLimit({ scope: outcome.scope, resetAt: outcome.resetAt });
            return;
          case "cut":
            // The partial text stays, marked cut, with Reintentar.
            if (replyText !== "") {
              updateReply(replyId, (reply) => ({ ...reply, status: "cut" }));
              return;
            }
            // Nothing came through: as for a network error.
            failWith(failureMessage({ type: "network" }));
            keepMessage();
            return;
          case "error":
          case "unavailable":
          case "network":
            failWith(failureMessage(outcome));
            keepMessage();
            return;
        }
      });
  }

  function send() {
    if (current.current !== undefined || limited || isBlank(draft)) return;
    const person: KeyedChatMessage = { id: newId(), role: "person", text: draft };
    setDraft("");
    run(draft, messages, [...messages, person], person.id);
  }

  function stop() {
    const turn = current.current;
    if (turn === undefined) return;
    current.current = undefined;
    setPending(false);
    turn.controller.abort();
    updateReply(turn.replyId, (reply) => ({ ...reply, status: "stopped" }));
  }

  function retry(replyId: number) {
    if (current.current !== undefined) return;
    const replyAt = messages.findIndex((message) => message.id === replyId);
    const personAt = messages.findLastIndex(
      (message, index) => index < replyAt && message.role === "person",
    );
    const person = messages[personAt];
    if (person?.role !== "person" || limited) return;
    // The kept message is being re-sent: it leaves the field.
    if (draft === person.text) setDraft("");
    run(person.text, messages.slice(0, personAt), messages);
  }

  return {
    card,
    pending,
    highlights,
    messages,
    draft,
    setDraft,
    streaming: messages.some((m) => m.role === "assistant" && m.status === "streaming"),
    limited,
    send,
    stop,
    retry,
    rejected,
  };
}
