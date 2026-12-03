import { useCallback, useEffect, useRef, useState } from "react";
import type { AllergyProfile } from "../shared/allergens";
import { isBlank } from "../shared/ingredient-list";
import type { ShownRecipeCard } from "../shared/recipes";
import type { AdaptationsValidationError } from "../shared/adaptations";
import type { Api } from "./api";
import { diffCards, type CardDiff } from "./card-diff";
import { buildChatWindow, type ChatMessage } from "./chat-thread";

/** A thread message with a stable id, for keys and updates. */
export type ThreadMessage = ChatMessage & { id: number };

export interface AdaptationChat {
  /** The card as it stands now: the original until an Adaptation replaces it. */
  card: ShownRecipeCard;
  /** A new card is on its way (`card_pending`): the card is dimmed. */
  pending: boolean;
  /** What the last Adaptation changed, highlighted until the next message is sent. */
  highlights: CardDiff | undefined;
  thread: readonly ThreadMessage[];
  /** A reply is streaming: Enviar is «■ Detener». */
  streaming: boolean;
  /** The message field's text. Kept when a turn is refused with a 400. */
  draft: string;
  setDraft(draft: string): void;
  /** Enviar: sends the draft as a new turn and clears the field. A blank draft isn't sent. */
  send(): void;
  /** Detener: aborts the reply in flight and keeps its text, marked stopped. */
  stop(): void;
  /** Reintentar on an incomplete reply: re-sends the message it answered. */
  retry(replyId: number): void;
  /** The server's 400 on the last turn, with the message it refused (now back in the field). */
  rejected: { message: string; error: AdaptationsValidationError } | undefined;
}

/**
 * One Adaptation Chat for one opened Recipe Card. Each turn sends the current
 * card, the latest Allergy Profile and the window built from the thread.
 * Remount it (a new `key`) to start a new chat from the original card.
 */
export function useAdaptationChat(
  api: Api,
  original: ShownRecipeCard,
  allergies: AllergyProfile,
): AdaptationChat {
  const [card, setCard] = useState(original);
  const [draft, setDraft] = useState("");
  const [thread, setThread] = useState<readonly ThreadMessage[]>([]);
  const [rejected, setRejected] = useState<AdaptationChat["rejected"]>();
  const [pending, setPending] = useState(false);
  const [highlights, setHighlights] = useState<CardDiff>();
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
      update: (reply: Extract<ThreadMessage, { role: "assistant" }>) => ThreadMessage,
    ) => {
      setThread((messages) =>
        messages.map((message) =>
          message.id === replyId && message.role === "assistant" ? update(message) : message,
        ),
      );
    },
    [],
  );

  /**
   * Runs one turn. `before` is the thread before the message being answered;
   * `base` is the thread the reply is appended to; `addedId` is the person
   * message this turn added, if any.
   */
  function run(
    message: string,
    before: readonly ThreadMessage[],
    base: readonly ThreadMessage[],
    addedId?: number,
  ) {
    const controller = new AbortController();
    const replyId = newId();
    current.current = { controller, replyId };
    setRejected(undefined);
    setHighlights(undefined);
    setPending(false);
    setThread([...base, { id: replyId, role: "assistant", text: "", status: "streaming" }]);
    const isCurrent = () => current.current?.controller === controller;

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
          updateReply(replyId, (reply) => ({ ...reply, text: reply.text + event.delta }));
        },
      )
      .then((outcome) => {
        if (!isCurrent()) return;
        current.current = undefined;
        // Whatever the outcome, the card is no longer on its way.
        setPending(false);
        switch (outcome.type) {
          case "done_text":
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
            // The turn never happened: take it out, and give the message back.
            setThread((messages) => messages.filter((m) => m.id !== replyId && m.id !== addedId));
            setRejected({ message, error: outcome.error });
            setDraft(message);
            return;
          case "aborted":
            updateReply(replyId, (reply) => ({ ...reply, status: "stopped" }));
            return;
          // The failure states each get their own copy in "Chat failures, cuts
          // and limits" (#48). Until then, the reply is marked as cut.
          case "error":
          case "usage_limit":
          case "unavailable":
          case "cut":
          case "network":
            updateReply(replyId, (reply) => ({ ...reply, status: "cut" }));
            return;
        }
      });
  }

  function send() {
    if (current.current !== undefined || isBlank(draft)) return;
    const person: ThreadMessage = { id: newId(), role: "person", text: draft };
    setDraft("");
    run(draft, thread, [...thread, person], person.id);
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
    const replyAt = thread.findIndex((message) => message.id === replyId);
    const personAt = thread.findLastIndex(
      (message, index) => index < replyAt && message.role === "person",
    );
    const person = thread[personAt];
    if (person?.role !== "person") return;
    run(person.text, thread.slice(0, personAt), thread);
  }

  return {
    card,
    pending,
    highlights,
    thread,
    draft,
    setDraft,
    streaming: thread.some((m) => m.role === "assistant" && m.status === "streaming"),
    send,
    stop,
    retry,
    rejected,
  };
}
