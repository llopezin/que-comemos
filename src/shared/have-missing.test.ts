import { describe, expect, it } from "vitest";
import { splitHaveMissing } from "./have-missing";

const line = (name: string, have: boolean) => ({
  name,
  quantity: "100 g",
  allergens: [],
  have,
});

describe("splitHaveMissing", () => {
  it("splits lines by the model's have flag, keeping their order", () => {
    const { have, missing } = splitHaveMissing([
      line("huevos", true),
      line("sal", false),
      line("patatas", true),
      line("aceite de oliva", false),
    ]);

    expect(have.map((l) => l.name)).toEqual(["huevos", "patatas"]);
    expect(missing.map((l) => l.name)).toEqual(["sal", "aceite de oliva"]);
  });

  it("does no matching of its own: a flag that disagrees with the name wins", () => {
    // "uebos" is the model's call: code never second-guesses the flag.
    const { have, missing } = splitHaveMissing([line("uebos", true), line("huevos", false)]);

    expect(have.map((l) => l.name)).toEqual(["uebos"]);
    expect(missing.map((l) => l.name)).toEqual(["huevos"]);
  });

  it("returns empty sides when nothing is had or nothing is missing", () => {
    expect(splitHaveMissing([line("arroz", true)])).toEqual({
      have: [line("arroz", true)],
      missing: [],
    });
    expect(splitHaveMissing([line("arroz", false)]).have).toEqual([]);
  });
});
