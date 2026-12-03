import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import {
  createFakeAiClient,
  hangUntilAbort,
  text,
  type Script,
} from "../../test/support/fake-ai-client";
import { renderApp } from "../../test/support/render-app";
import { success } from "../../test/support/scenarios";

/** Proposes, opens the Tortilla card, and returns the fake with the chat scripts queued after the proposals one. */
async function openTortilla(chatScripts: readonly Script[]) {
  const person = userEvent.setup();
  const ai = createFakeAiClient([...success.scripts, ...chatScripts]);
  const rendered = renderApp({ deps: { aiClientFactory: () => ai } });
  await person.type(screen.getByRole("textbox", { name: "Lo que tienes" }), success.ingredients);
  await person.click(screen.getByRole("button", { name: "Proponer" }));
  await screen.findByRole("list", { name: "Propuestas" });
  await person.click(screen.getByRole("button", { name: "Tortilla de patatas" }));
  return { person, ai, ...rendered };
}

const messageField = () => screen.getByRole("textbox", { name: "Tu mensaje" });
const chat = () => screen.getByRole("log", { name: "Chat de la receta" });

describe("Detener in the Adaptation Chat (row 2)", () => {
  it("stops a reply after its text has rendered: the fake's signal aborts, the partial text stays marked incomplete, the card is untouched", async () => {
    const { person, ai } = await openTortilla([
      [text("Sí, "), text("puedes congelarla"), hangUntilAbort()],
    ]);

    await person.type(messageField(), "¿Puedo congelarla?");
    await person.click(screen.getByRole("button", { name: "Enviar" }));
    await within(chat()).findByText(/Sí, puedes congelarla/);
    const call = ai.calls[1];
    if (call === undefined) throw new Error("the chat did not call the AI Client");
    expect(call.method).toBe("adaptRecipe");
    expect(call.signal.aborted).toBe(false);

    await person.click(screen.getByRole("button", { name: "■ Detener" }));

    await expect.poll(() => call.signal.aborted).toBe(true);
    const stopped = await within(chat()).findByText("Detenida. La respuesta está incompleta.");
    const bubble = stopped.closest(".chat-bubble");
    if (!(bubble instanceof HTMLElement)) throw new Error("no stopped bubble");
    within(bubble).getByText(/Sí, puedes congelarla/);
    within(bubble).getByRole("button", { name: "Reintentar" });
    const card = screen.getByRole("tabpanel", { name: "Tortilla de patatas" });
    within(card).getByRole("heading", { name: "Tortilla de patatas" });
    screen.getByRole("button", { name: "Enviar" });
  });
});
