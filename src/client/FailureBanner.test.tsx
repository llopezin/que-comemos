import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { createFakeAiClient, type Script } from "../../test/support/fake-ai-client";
import { renderApp, type RenderAppOptions } from "../../test/support/render-app";
import { aiClientFailure, invalidTwice, refusal, success } from "../../test/support/scenarios";
import { MissingApiKeyError } from "../server/ai-client-factory";
import { PROPOSALS_PATH } from "../shared/proposals";

const OVERLOADED =
  "Claude está saturado ahora mismo. Tu lista sigue aquí: prueba otra vez en un momento.";
const TIMEOUT =
  "Claude no ha respondido a tiempo y hemos cancelado la petición. Tu lista sigue aquí.";
const INVALID_OUTPUT =
  "Claude ha devuelto recetas incompletas dos veces seguidas. Prueba otra vez o cambia un poco la lista.";
const REFUSAL =
  "Claude no ha propuesto recetas con esta lista. Prueba a escribirla de otra forma o añadir ingredientes.";
const GENERIC = "No hemos podido completar la petición. Tu lista sigue aquí.";

const LIST = "huevos, patatas";

function renderWithAi(scripts: readonly Script[], options: RenderAppOptions = {}) {
  const ai = createFakeAiClient(scripts);
  const rendered = renderApp({ ...options, deps: { aiClientFactory: () => ai, ...options.deps } });
  return { ai, ...rendered };
}

const list = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Lo que tienes" });
const proponer = () => screen.getByRole("button", { name: "Proponer" });

async function proposeList() {
  const person = userEvent.setup();
  await person.type(list(), LIST);
  await person.click(proponer());
  return person;
}

/** The red banner holding `text`, once it shows. */
async function findBanner(text: string): Promise<HTMLElement> {
  const message = await screen.findByText(text);
  const banner = message.closest<HTMLElement>('[role="alert"]');
  if (banner === null) throw new Error(`"${text}" is not in an alert`);
  return banner;
}

/** Fails only the proposals POST, `times` times, and passes everything else on. */
function failProposals(
  times: number,
  answer: () => Promise<Response>,
): RenderAppOptions["network"] {
  let failed = 0;
  return (request, forward) => {
    if (request.method === "POST" && new URL(request.url).pathname === PROPOSALS_PATH) {
      if (failed < times) {
        failed += 1;
        return answer();
      }
    }
    return forward(request);
  };
}

describe("the red banner, with Reintentar (rows 3, 4 and 6)", () => {
  it.each([
    ["Claude stays overloaded", "overloaded", OVERLOADED],
    ["Claude is rate limited", "rate_limited", OVERLOADED],
    ["Claude times out", "timeout", TIMEOUT],
    ["Claude's stream stalls", "stalled", TIMEOUT],
  ] as const)("shows when %s and keeps the list", async (_case, failure, text) => {
    renderWithAi(aiClientFailure(failure).scripts);

    await proposeList();

    const banner = await findBanner(text);
    within(banner).getByRole("button", { name: "Reintentar" });
    expect(list().value).toBe(LIST);
  });

  it("shows when the output was invalid twice", async () => {
    renderWithAi(invalidTwice.scripts);

    await proposeList();

    const banner = await findBanner(INVALID_OUTPUT);
    within(banner).getByRole("button", { name: "Reintentar" });
    expect(list().value).toBe(LIST);
  });

  it("re-sends the current list on Reintentar and shows the proposals", async () => {
    const { ai } = renderWithAi([...aiClientFailure("overloaded").scripts, ...success.scripts]);

    const person = await proposeList();
    const banner = await findBanner(OVERLOADED);
    await person.type(list(), ", arroz");
    await person.click(within(banner).getByRole("button", { name: "Reintentar" }));

    await screen.findByRole("list", { name: "Propuestas" });
    expect(ai.calls).toMatchObject([
      { input: { ingredientList: LIST } },
      { input: { ingredientList: `${LIST}, arroz` } },
    ]);
    expect(screen.queryByText(OVERLOADED)).toBeNull();
    expect(list().value).toBe(`${LIST}, arroz`);
  });
});

describe("the red banner on a refusal (row 8)", () => {
  it("shows without Reintentar, keeps the list and leaves Proponer working", async () => {
    const { ai } = renderWithAi([...refusal.scripts, ...success.scripts]);

    const person = await proposeList();

    const banner = await findBanner(REFUSAL);
    expect(within(banner).queryByRole("button", { name: "Reintentar" })).toBeNull();
    expect(list().value).toBe(LIST);

    await person.click(proponer());
    await screen.findByRole("list", { name: "Propuestas" });
    expect(ai.calls).toHaveLength(2);
  });
});

describe("the generic red banner", () => {
  it("shows when the server has no API key, and Reintentar sends again", async () => {
    let builds = 0;
    renderWithAi([], {
      deps: {
        aiClientFactory: () => {
          builds += 1;
          throw new MissingApiKeyError("ANTHROPIC_API_KEY");
        },
      },
    });

    const person = await proposeList();
    const banner = await findBanner(GENERIC);
    expect(list().value).toBe(LIST);

    await person.click(within(banner).getByRole("button", { name: "Reintentar" }));
    await findBanner(GENERIC);
    expect(builds).toBe(2);
  });

  it("shows on a network error, and Reintentar sends again", async () => {
    const { ai } = renderWithAi(success.scripts, {
      network: failProposals(1, () => Promise.reject(new TypeError("fetch failed"))),
    });

    const person = await proposeList();
    const banner = await findBanner(GENERIC);
    expect(list().value).toBe(LIST);
    expect(ai.calls).toHaveLength(0);

    await person.click(within(banner).getByRole("button", { name: "Reintentar" }));
    await screen.findByRole("list", { name: "Propuestas" });
    expect(ai.calls).toHaveLength(1);
  });

  it.each([
    [
      "the stream closes with no terminal event",
      () => Promise.resolve(new Response("", { headers: { "content-type": "text/event-stream" } })),
    ],
    [
      "the server fails without SSE",
      () => Promise.resolve(new Response("Bad Gateway", { status: 502 })),
    ],
  ])("shows when %s", async (_case, answer) => {
    renderWithAi([], { network: failProposals(1, answer) });

    await proposeList();

    const banner = await findBanner(GENERIC);
    within(banner).getByRole("button", { name: "Reintentar" });
    expect(list().value).toBe(LIST);
  });
});
