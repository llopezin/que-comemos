// The Adaptation Chat's app message for each failed turn (the state → UI
// table, #8). The card is never touched, and the typed message is kept.
import type { AdaptationsOutcome } from "./api";
import type { ChatMessage } from "./chat-messages";

/** The outcomes that end a turn in an app message. */
export type ChatFailure = Extract<
  AdaptationsOutcome,
  { type: "error" | "unavailable" | "network" }
>;

type AppMessage = Extract<ChatMessage, { role: "app" }>;

const OVERLOADED: AppMessage = {
  role: "app",
  text: "Claude está saturado ahora mismo. Tu mensaje sigue aquí: prueba otra vez.",
  retry: true,
};

const TIMEOUT: AppMessage = {
  role: "app",
  text: "Claude no ha respondido a tiempo y hemos cancelado la petición. Tu mensaje sigue aquí.",
  retry: true,
};

/** A refusal or an empty reply: rephrasing helps, re-sending doesn't. */
const REFUSAL: AppMessage = {
  role: "app",
  text: "Claude no ha respondido a esto. Prueba a pedirlo de otra forma.",
};

/** No API key on the server (503), or no answer we could read: as for proposals. */
const GENERIC: AppMessage = {
  role: "app",
  text: "No hemos podido completar la petición. Tu mensaje sigue aquí.",
  retry: true,
};

/**
 * Our 400 on the card, the window or the allergies: the client sent something
 * the server can't take, so re-sending won't help, but choosing the recipe
 * again starts a clean chat.
 */
export const REJECTED: AppMessage = {
  role: "app",
  text: "No hemos podido enviar tu mensaje. Prueba a elegir la receta otra vez.",
};

export function failureMessage(failure: ChatFailure): AppMessage {
  if (failure.type !== "error") return GENERIC;
  switch (failure.kind) {
    case "overloaded":
      return OVERLOADED;
    case "timeout":
      return TIMEOUT;
    case "refusal":
      return REFUSAL;
  }
}
