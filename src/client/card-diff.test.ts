import { describe, expect, it } from "vitest";
import { patatasALoPobre, shownTortilla, tortillaPara4 } from "../../test/support/scenarios";
import { diffCards } from "./card-diff";

const shown = <T extends object>(card: T) => ({ ...card, allergens: [] });

describe("diffCards", () => {
  it("marks nothing when the card is unchanged", () => {
    expect(diffCards(shownTortilla, shownTortilla)).toEqual({
      name: false,
      minutes: false,
      servings: false,
      ingredients: new Set(),
      steps: new Set(),
    });
  });

  it("marks the servings, the lines whose quantity changed and the added line, by index in the new card", () => {
    expect(diffCards(shownTortilla, shown(tortillaPara4))).toEqual({
      name: false,
      minutes: false,
      servings: true,
      // huevos 4 → 8, patatas 500 g → 1 kg, and the new cebolla.
      ingredients: new Set([0, 1, 4]),
      steps: new Set(),
    });
  });

  it("marks the name, the time, and every step that is new or reworded", () => {
    const diff = diffCards(shownTortilla, shown(patatasALoPobre));

    expect(diff).toMatchObject({ name: true, minutes: true, servings: false });
    expect(diff.steps).toEqual(new Set([0, 1]));
  });

  it("matches a line by its name, whatever its position, case or surrounding spaces", () => {
    const [huevos, patatas, aceite, sal] = shownTortilla.ingredients;
    const [pela, frie, bate] = shownTortilla.steps;
    if (!huevos || !patatas || !aceite || !sal || !pela || !frie || !bate) {
      throw new Error("the Tortilla fixture changed");
    }
    const reordered = {
      ...shownTortilla,
      ingredients: [{ ...sal, name: " Sal " }, huevos, patatas, aceite],
      steps: [frie, pela, bate],
    };

    expect(diffCards(shownTortilla, reordered)).toMatchObject({
      ingredients: new Set(),
      steps: new Set(),
    });
  });

  it("marks a line whose have flag changed, since it moves between Tienes and Te falta", () => {
    const bought = {
      ...shownTortilla,
      ingredients: shownTortilla.ingredients.map((line, index) =>
        index === 2 ? { ...line, have: true } : line,
      ),
    };

    expect(diffCards(shownTortilla, bought).ingredients).toEqual(new Set([2]));
  });

  it("matches lines that share a name in order: the first old one to the first new one", () => {
    const [huevos, patatas, aceite, sal] = shownTortilla.ingredients;
    if (!huevos || !patatas || !aceite || !sal) throw new Error("the Tortilla fixture changed");
    const twoSal = (first: string, second: string) => ({
      ...shownTortilla,
      ingredients: [
        huevos,
        { ...sal, quantity: first },
        patatas,
        aceite,
        { ...sal, quantity: second },
      ],
    });

    expect(
      diffCards(twoSal("al gusto", "una pizca"), twoSal("al gusto", "una pizca")).ingredients,
    ).toEqual(new Set());
    expect(
      diffCards(twoSal("al gusto", "una pizca"), twoSal("al gusto", "dos pizcas")).ingredients,
    ).toEqual(new Set([4]));
  });
});
