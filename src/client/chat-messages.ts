// The Adaptation Chat messages as the browser keeps them, and the window it sends
// with each turn (ADR 0004).
import type { AllergenId } from "../shared/allergens";
import {
  ASSISTANT_TEXT_MAX,
  CHAT_WINDOW_MAX_ENTRIES,
  type ChatWindow,
  type ChatWindowEntry,
  type NotAppliedReason,
} from "../shared/chat-window";

/**
 * How far a reply got. Stopped and cut replies are incomplete. A failed reply
 * is the text that came before the turn failed: an app message follows it.
 */
export type ReplyStatus = "streaming" | "complete" | "stopped" | "cut" | "failed";

export type ChatMessage =
  | { role: "person"; text: string }
  | {
      role: "assistant";
      text: string;
      status: ReplyStatus;
      notApplied?: NotAppliedReason;
      /** The Allergen Check's conflicts when `notApplied` is `allergen`. Never sent to Claude. */
      conflicts?: readonly AllergenId[];
    }
  /**
   * A message from the app itself, e.g. a failure. Never sent to Claude.
   * `retry`: it offers Reintentar, which re-sends the message it follows.
   */
  | { role: "app"; text: string; retry?: boolean };

/**
 * The window for the next turn, from the messages before the message being
 * sent: the last 6 person and complete assistant entries. Incomplete replies
 * and app messages are left out; assistant text is trimmed to its cap.
 */
export function buildChatWindow(messages: readonly ChatMessage[]): ChatWindow {
  const entries: ChatWindowEntry[] = [];
  for (const message of messages) {
    if (message.role === "person") entries.push({ role: "person", text: message.text });
    if (message.role === "assistant" && message.status === "complete") {
      const text = Array.from(message.text).slice(0, ASSISTANT_TEXT_MAX).join("");
      entries.push(
        message.notApplied === undefined
          ? { role: "assistant", text }
          : { role: "assistant", text, notApplied: message.notApplied },
      );
    }
  }
  return entries.slice(-CHAT_WINDOW_MAX_ENTRIES);
}
