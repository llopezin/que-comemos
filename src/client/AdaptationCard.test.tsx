import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import {
  createFakeAiClient,
  done,
  hangUntilAbort,
  output,
  outputStarted,
  text,
  type FakeAiCall,
  type Script,
} from "../../test/support/fake-ai-client";
import { renderApp } from "../../test/support/render-app";
import {
  chatCard,
  chatInjection,
  chatInvalidTwice,
  patatasALoPobre,
  success,
} from "../../test/support/scenarios";

type Person = ReturnType<typeof userEvent.setup>;

const profileEntry = (label: string) =>
  within(screen.getByRole("region", { name: "Alergias e intolerancias" })).getByRole("checkbox", {
    name: label,
  });

/** Ticks the given profile entries, proposes, and opens the Tortilla card. */
async function openTortilla(chatScripts: readonly Script[], allergies: readonly string[] = []) {
  const person = userEvent.setup();
  const ai = createFakeAiClient([...success.scripts, ...chatScripts]);
  const rendered = renderApp({ deps: { aiClientFactory: () => ai } });
  for (const label of allergies) await person.click(profileEntry(label));
  await person.type(screen.getByRole("textbox", { name: "Lo que tienes" }), success.ingredients);
  await person.click(screen.getByRole("button", { name: "Proponer" }));
  await screen.findByRole("list", { name: "Propuestas" });
  await person.click(screen.getByRole("button", { name: "Tortilla de patatas" }));
  return { person, ai, ...rendered };
}

const chat = () => screen.getByRole("log", { name: "Chat de la receta" });
const panel = () => screen.getByRole("tabpanel", { name: "Tortilla de patatas" });

async function sendMessage(person: Person, message: string) {
  await person.click(screen.getByRole("textbox", { name: "Tu mensaje" }));
  await person.paste(message);
  await person.click(screen.getByRole("button", { name: "Enviar" }));
}

function chatCalls(calls: readonly FakeAiCall[]) {
  return calls.flatMap((call) => (call.method === "adaptRecipe" ? [call] : []));
}

const UPDATED = "Ficha actualizada · los cambios están resaltados";
const PENDING = "Preparando la ficha actualizada…";

describe("a card Adaptation (row 1b)", () => {
  it("dims the card with «Preparando la ficha actualizada…» once the new card starts, and clears it on Detener, keeping the card", async () => {
    const { person } = await openTortilla([
      [text("La paso a 4 raciones."), outputStarted(), hangUntilAbort()],
    ]);

    await sendMessage(person, "para 4 personas");

    await within(panel()).findByText(PENDING);
    expect(panel().querySelector(".recipe-card-pending")).not.toBeNull();

    await person.click(screen.getByRole("button", { name: "■ Detener" }));

    await screen.findByRole("button", { name: "Enviar" });
    expect(within(panel()).queryByText(PENDING)).toBeNull();
    expect(panel().querySelector(".recipe-card-pending")).toBeNull();
    within(panel()).getByText("2 raciones");
  });

  it("swaps in the new card with its changes highlighted, until the next message is sent", async () => {
    const { person } = await openTortilla([...chatCard.scripts, [text("Sí."), done()]]);

    await sendMessage(person, "para 4 personas");

    await within(panel()).findByText(UPDATED);
    expect(within(panel()).queryByText(PENDING)).toBeNull();
    expect(within(panel()).getByText("4 raciones").classList.contains("changed")).toBe(true);
    expect(within(panel()).getByText("35 min").classList.contains("changed")).toBe(false);
    expect(within(panel()).getByText("huevos — 8 unidades").classList.contains("changed")).toBe(
      true,
    );
    expect(within(panel()).getByText("cebolla — 1 unidad").classList.contains("changed")).toBe(
      true,
    );
    expect(
      within(panel()).getByText("aceite de oliva — 100 ml").classList.contains("changed"),
    ).toBe(false);

    await sendMessage(person, "¿Puedo congelarla?");

    expect(within(panel()).queryByText(UPDATED)).toBeNull();
    expect(panel().querySelector(".changed")).toBeNull();
    within(panel()).getByText("4 raciones");
  });
});

describe("a change that isn't applied (rows 6 and 7)", () => {
  it("shows the allergen refusal in red, naming the conflict, and keeps the previous card", async () => {
    const { person, ai } = await openTortilla(
      [...chatInjection.scripts, [text("Vale."), done()]],
      ["Cacahuetes"],
    );

    await sendMessage(person, chatInjection.message);

    const refusal = await within(chat()).findByText(
      "No he aplicado el cambio: la nueva versión contiene cacahuete, que está en tu perfil.",
    );
    expect(refusal.classList.contains("chat-app-danger")).toBe(true);
    expect(within(chat()).queryByRole("button", { name: "Reintentar" })).toBeNull();
    within(panel()).getByRole("heading", { name: "Tortilla de patatas" });
    expect(within(panel()).queryByText(PENDING)).toBeNull();
    expect(screen.queryByText("Ensalada de arroz con cacahuetes")).toBeNull();

    await sendMessage(person, "vale, déjala como estaba");

    await within(chat()).findByText("Vale.");
    expect(chatCalls(ai.calls)[1]?.input.window).toEqual([
      { role: "person", text: chatInjection.message },
      { role: "assistant", text: "Hecho.", notApplied: "allergen" },
    ]);
  });

  it("shows the incomplete-card copy with Reintentar, which re-sends the same message", async () => {
    const { person, ai } = await openTortilla([...chatInvalidTwice.scripts, ...chatCard.scripts]);

    await sendMessage(person, "para 4 personas");

    await within(chat()).findByText(
      "No he podido aplicar el cambio: la ficha nueva llegó incompleta. Prueba a pedirlo otra vez.",
    );
    within(panel()).getByText("2 raciones");
    expect(within(panel()).queryByText(PENDING)).toBeNull();

    await person.click(within(chat()).getByRole("button", { name: "Reintentar" }));

    await within(panel()).findByText("4 raciones");
    const calls = chatCalls(ai.calls);
    expect(calls).toHaveLength(3);
    expect(calls[2]?.input).toMatchObject({ request: "para 4 personas", window: [] });
  });

  it("carries the invalid_output marker on that reply in the next turn's window", async () => {
    const { person, ai } = await openTortilla([
      ...chatInvalidTwice.scripts,
      [text("Vale."), done()],
    ]);
    await sendMessage(person, "para 4 personas");
    await within(chat()).findByText(/la ficha nueva llegó incompleta/);

    await sendMessage(person, "déjalo");

    await within(chat()).findByText("Vale.");
    // Reintentar is offered only on the latest entry: the older message loses it.
    within(chat()).getByText(/la ficha nueva llegó incompleta/);
    expect(within(chat()).queryByRole("button", { name: "Reintentar" })).toBeNull();
    expect(chatCalls(ai.calls)[2]?.input.window).toEqual([
      { role: "person", text: "para 4 personas" },
      { role: "assistant", text: "La paso a 4 raciones.", notApplied: "invalid_output" },
    ]);
  });
});

describe("a profile change that makes the open card conflict (row 7)", () => {
  const NOTICE =
    "Esta receta ya no encaja con tu perfil de alergias: contiene huevo. Pídele al chat que lo cambie o elige otra receta.";

  it("hides the card body behind the notice, keeps the chat usable, and shows the card again after a passing Adaptation", async () => {
    const { person, ai } = await openTortilla([
      [text("Sin huevo."), outputStarted(), output(patatasALoPobre), done()],
    ]);

    await person.click(profileEntry("Huevo"));

    within(panel()).getByText(NOTICE);
    expect(within(panel()).queryByRole("heading", { name: "Pasos" })).toBeNull();
    expect(within(panel()).queryByText(/huevos —/)).toBeNull();

    await sendMessage(person, "quítale el huevo");

    await within(panel()).findByRole("heading", { name: "Patatas a lo pobre" });
    expect(within(panel()).queryByText(NOTICE)).toBeNull();
    expect(chatCalls(ai.calls)[0]?.input.allergyProfile).toEqual(["eggs"]);
  });

  it("shows the card again when the entry is unticked", async () => {
    const { person } = await openTortilla([]);

    await person.click(profileEntry("Huevo"));
    within(panel()).getByText(NOTICE);

    await person.click(profileEntry("Huevo"));

    expect(within(panel()).queryByText(NOTICE)).toBeNull();
    within(panel()).getByRole("heading", { name: "Pasos" });
  });

  it("names a peanut conflict as the state table words it", async () => {
    const satay = {
      ...patatasALoPobre,
      name: "Pollo satay",
      ingredients: [
        {
          name: "crema de cacahuete",
          quantity: "60 g",
          allergens: ["peanuts" as const],
          have: false,
        },
      ],
    };
    const { person } = await openTortilla([
      [text("Con cacahuete."), outputStarted(), output(satay), done()],
    ]);
    await sendMessage(person, "hazla satay");
    await within(panel()).findByRole("heading", { name: "Pollo satay" });

    await person.click(profileEntry("Cacahuetes"));

    within(panel()).getByText(
      "Esta receta ya no encaja con tu perfil de alergias: contiene cacahuete. Pídele al chat que lo cambie o elige otra receta.",
    );
  });
});
