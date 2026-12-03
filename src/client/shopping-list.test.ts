import { describe, expect, it } from "vitest";
import { addMissing, normaliseName, type ShoppingList } from "./shopping-list";

const line = (name: string, quantity: string) => ({ name, quantity });

describe("normaliseName", () => {
  it.each([
    ["Cebolla", "cebolla"],
    ["  cebolla ", "cebolla"],
    ["CEBOLLA", "cebolla"],
    ["Champiñones", "champinones"],
    ["Aceite   de\toliva", "aceite de oliva"],
    ["  ÁJO  ", "ajo"],
  ])("normalises %j to %j", (name, key) => {
    expect(normaliseName(name)).toBe(key);
  });

  it("does no plural or synonym matching", () => {
    expect(normaliseName("cebollas")).not.toBe(normaliseName("cebolla"));
  });
});

describe("addMissing", () => {
  it("adds each line as an item with the recipe's quantity, keeping the first spelling", () => {
    const list = addMissing([], "Tortilla", [line("Cebolla", "1 ud"), line("sal", "1 pizca")]);

    expect(list).toEqual([
      {
        key: "cebolla",
        name: "Cebolla",
        checked: false,
        sources: [{ recipe: "Tortilla", quantity: "1 ud" }],
      },
      {
        key: "sal",
        name: "sal",
        checked: false,
        sources: [{ recipe: "Tortilla", quantity: "1 pizca" }],
      },
    ]);
  });

  it("merges names that differ in case, accents or spacing, keeping each recipe's quantity", () => {
    let list = addMissing([], "Tortilla", [line("Cebolla", "1 ud")]);
    list = addMissing(list, "Sofrito", [line(" CEBOLLA ", "2 ud")]);

    expect(list).toEqual([
      {
        key: "cebolla",
        name: "Cebolla",
        checked: false,
        sources: [
          { recipe: "Tortilla", quantity: "1 ud" },
          { recipe: "Sofrito", quantity: "2 ud" },
        ],
      },
    ]);
  });

  it("replaces a recipe's quantity when it is added again, never duplicating it", () => {
    let list = addMissing([], "Tortilla", [line("huevos", "4 unidades")]);
    list = addMissing(list, "Tortilla", [line("Huevos", "8 unidades")]);

    expect(list).toEqual([
      {
        key: "huevos",
        name: "huevos",
        checked: false,
        sources: [{ recipe: "Tortilla", quantity: "8 unidades" }],
      },
    ]);
  });

  it("unticks a ticked item that gains a new recipe, and keeps other ticks", () => {
    const ticked: ShoppingList = [
      {
        key: "sal",
        name: "sal",
        checked: true,
        sources: [{ recipe: "Tortilla", quantity: "1 pizca" }],
      },
      {
        key: "ajo",
        name: "ajo",
        checked: true,
        sources: [{ recipe: "Arroz", quantity: "1 diente" }],
      },
    ];

    const list = addMissing(ticked, "Sofrito", [line("Sal", "2 pizcas")]);

    expect(list.map(({ key, checked }) => ({ key, checked }))).toEqual([
      { key: "sal", checked: false },
      { key: "ajo", checked: true },
    ]);
  });

  it("keeps a ticked item ticked when the same recipe is added again with the same quantity", () => {
    const ticked: ShoppingList = [
      {
        key: "sal",
        name: "sal",
        checked: true,
        sources: [{ recipe: "Tortilla", quantity: "1 pizca" }],
      },
    ];

    expect(addMissing(ticked, "Tortilla", [line("sal", "1 pizca")])[0]?.checked).toBe(true);
  });

  it("unticks a ticked item when the same recipe is added again with a new quantity", () => {
    const ticked: ShoppingList = [
      {
        key: "huevos",
        name: "huevos",
        checked: true,
        sources: [{ recipe: "Tortilla", quantity: "4 unidades" }],
      },
    ];

    expect(addMissing(ticked, "Tortilla", [line("huevos", "8 unidades")])).toEqual([
      {
        key: "huevos",
        name: "huevos",
        checked: false,
        sources: [{ recipe: "Tortilla", quantity: "8 unidades" }],
      },
    ]);
  });

  it("does not change the list it was given", () => {
    const before: ShoppingList = [
      {
        key: "sal",
        name: "sal",
        checked: true,
        sources: [{ recipe: "Tortilla", quantity: "1 pizca" }],
      },
    ];
    const copy = structuredClone(before);

    addMissing(before, "Sofrito", [line("sal", "2 pizcas"), line("ajo", "1 diente")]);

    expect(before).toEqual(copy);
  });
});
