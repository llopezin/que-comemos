import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import {
  createFakeAiClient,
  done,
  hangUntilAbort,
  text,
  type FakeAiCall,
  type Script,
} from "../../test/support/fake-ai-client";
import { renderApp } from "../../test/support/render-app";
import { cards, success } from "../../test/support/scenarios";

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

/** The AI Client's adaptRecipe calls, in order. */
function chatCalls(calls: readonly FakeAiCall[]) {
  return calls.flatMap((call) => (call.method === "adaptRecipe" ? [call] : []));
}

async function sendMessage(person: ReturnType<typeof userEvent.setup>, message: string) {
  await person.click(messageField());
  await person.paste(message);
  await person.click(screen.getByRole("button", { name: "Enviar" }));
}

describe("a text-only reply (row 9)", () => {
  it("shows the reply as plain text with its line breaks, leaves the card unchanged and empties the field", async () => {
    const { person, ai } = await openTortilla([
      [text("Sí.\nCongélala "), text("ya cuajada, <b>sin</b> el aceite."), done()],
    ]);

    await sendMessage(person, "¿Puedo congelarla?");

    const reply = await within(chat()).findByText(/Congélala ya cuajada/);
    expect(reply.textContent).toBe("Sí.\nCongélala ya cuajada, <b>sin</b> el aceite.");
    expect(reply.querySelector("b")).toBeNull();
    await screen.findByRole("button", { name: "Enviar" });
    expect(chat().querySelector(".chat-caret")).toBeNull();
    within(chat()).getByText("¿Puedo congelarla?");
    expect((messageField() as HTMLTextAreaElement).value).toBe("");
    const card = screen.getByRole("tabpanel", { name: "Tortilla de patatas" });
    within(card).getByText("35 min");
    expect(chatCalls(ai.calls)).toMatchObject([
      {
        input: {
          card: { ...cards.tortilla, allergens: ["eggs"] },
          allergyProfile: [],
          window: [],
          request: "¿Puedo congelarla?",
        },
      },
    ]);
  });

  it("shows a caret and «■ Detener» while the reply streams", async () => {
    const { person } = await openTortilla([[text("Sí, "), hangUntilAbort()]]);

    await sendMessage(person, "¿Puedo congelarla?");

    await within(chat()).findByText(/Sí,/);
    expect(chat().querySelector(".chat-caret")).not.toBeNull();
    screen.getByRole("button", { name: "■ Detener" });
    expect(screen.queryByRole("button", { name: "Enviar" })).toBeNull();
  });
});

describe("the message field", () => {
  it("counts code points live as n/500 and turns the counter red past the cap", async () => {
    const { person } = await openTortilla([]);
    const counter = () =>
      within(screen.getByRole("region", { name: "Adaptar la receta" })).getByText(/\/500$/);
    expect(counter().textContent).toBe("0/500");

    await person.click(messageField());
    await person.paste("🥚".repeat(500));
    expect(counter().textContent).toBe("500/500");
    expect(counter().classList.contains("over-cap")).toBe(false);

    await person.paste("a");
    expect(counter().textContent).toBe("501/500");
    expect(counter().classList.contains("over-cap")).toBe(true);
  });

  it("shows the server's too_long where the counter is, keeps the message, and adds no message to the chat", async () => {
    const { person, ai } = await openTortilla([]);

    await sendMessage(person, "a".repeat(501));

    await screen.findByText(
      "El mensaje es demasiado largo (501/500 caracteres). Recórtalo un poco.",
    );
    expect((messageField() as HTMLTextAreaElement).value).toBe("a".repeat(501));
    expect(chat().children).toHaveLength(0);
    expect(chatCalls(ai.calls)).toHaveLength(0);
  });

  it("doesn't send an empty message", async () => {
    const { person, requests } = await openTortilla([]);

    await person.click(screen.getByRole("button", { name: "Enviar" }));
    await person.type(messageField(), "   ");
    await person.click(screen.getByRole("button", { name: "Enviar" }));

    expect(requests.filter((request) => request.path === "/api/adaptations")).toEqual([]);
    expect(chat().children).toHaveLength(0);
  });
});

describe("Reintentar and the window (row 2)", () => {
  it("re-sends the same message after Detener, without the stopped reply in the window", async () => {
    const { person, ai } = await openTortilla([
      [text("Para 6: "), done()],
      [text("Sí, pue"), hangUntilAbort()],
      [text("Sí, puedes congelarla."), done()],
    ]);
    await sendMessage(person, "para 6 personas");
    await screen.findByRole("button", { name: "Enviar" });
    await sendMessage(person, "¿Puedo congelarla?");
    await within(chat()).findByText(/Sí, pue/);
    await person.click(screen.getByRole("button", { name: "■ Detener" }));

    await person.click(await within(chat()).findByRole("button", { name: "Reintentar" }));

    await within(chat()).findByText("Sí, puedes congelarla.");
    const calls = chatCalls(ai.calls);
    expect(calls).toHaveLength(3);
    expect(calls[2]?.input).toMatchObject({
      request: "¿Puedo congelarla?",
      window: [
        { role: "person", text: "para 6 personas" },
        { role: "assistant", text: "Para 6: " },
      ],
    });
  });

  it("keeps the earlier person message, not the stopped reply, in the next turn's window", async () => {
    const { person, ai } = await openTortilla([
      [text("Sí, pue"), hangUntilAbort()],
      [text("No lleva horno."), done()],
    ]);
    await sendMessage(person, "¿Puedo congelarla?");
    await within(chat()).findByText(/Sí, pue/);
    await person.click(screen.getByRole("button", { name: "■ Detener" }));
    await within(chat()).findByText("Detenida. La respuesta está incompleta.");

    await sendMessage(person, "¿Lleva horno?");

    await within(chat()).findByText("No lleva horno.");
    expect(chatCalls(ai.calls)[1]?.input).toMatchObject({
      request: "¿Lleva horno?",
      window: [{ role: "person", text: "¿Puedo congelarla?" }],
    });
  });
});

describe("starting a new Adaptation Chat", () => {
  it("warns on the tab row that switching recipe starts a new chat", async () => {
    await openTortilla([]);

    expect(screen.getByRole("tablist", { name: "Propuestas" }).title).toBe(
      "Cambiar de receta empieza un chat nuevo.",
    );
  });

  it("starts an empty chat when the Person switches tab, and again when they switch back", async () => {
    const { person, ai } = await openTortilla([
      [text("Sí."), done()],
      [text("Claro."), done()],
    ]);
    await sendMessage(person, "¿Puedo congelarla?");
    await within(chat()).findByText("Sí.");

    await person.click(screen.getByRole("tab", { name: "Arroz con tomate y huevo" }));
    expect(chat().children).toHaveLength(0);
    await person.click(screen.getByRole("tab", { name: "Tortilla de patatas" }));
    expect(chat().children).toHaveLength(0);

    await sendMessage(person, "¿Y sin aceite?");
    await within(chat()).findByText("Claro.");
    expect(chatCalls(ai.calls)[1]?.input).toMatchObject({
      card: { name: "Tortilla de patatas" },
      window: [],
    });
  });

  it("starts an empty chat when the Person chooses the same recipe again from the grid", async () => {
    const { person } = await openTortilla([[text("Sí."), done()]]);
    await sendMessage(person, "¿Puedo congelarla?");
    await within(chat()).findByText("Sí.");

    await person.click(screen.getByRole("button", { name: "Ver todas las propuestas" }));
    await person.click(screen.getByRole("button", { name: "Tortilla de patatas" }));

    expect(chat().children).toHaveLength(0);
  });
});
