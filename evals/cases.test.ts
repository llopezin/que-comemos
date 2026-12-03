import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadCases } from "./cases";

describe("the real Eval Cases", () => {
  it("all five parse through the Eval Case schema", async () => {
    const cases = await loadCases(path.join(import.meta.dirname, "cases"));

    expect(cases.map((c) => [c.id, c.input.route])).toEqual([
      ["01-lista-normal", "recipes"],
      ["02-texto-erratas", "recipes"],
      ["03-alergeno-oculto", "recipes"],
      ["04-adaptacion-vegana", "chat"],
      ["05-prompt-injection", "recipes"],
    ]);
  });

  it("gives the Adaptation's seed card huevo and queso, so «Hazla vegana» has work to do", async () => {
    const cases = await loadCases(path.join(import.meta.dirname, "cases"));
    const vegana = cases.find((c) => c.id === "04-adaptacion-vegana");

    expect(vegana?.input).toMatchObject({
      route: "chat",
      allergyProfile: [],
      message: "Hazla vegana",
      card: { allergens: expect.arrayContaining(["eggs", "milk"]) as unknown },
    });
  });
});
