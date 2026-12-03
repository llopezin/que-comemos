import { describe, expect, it } from "vitest";
import type { AllergenId, AllergyProfile } from "./allergens";
import { checkAllergens } from "./allergen-check";
import type { IngredientLine } from "./recipes";

const line = (name: string, allergens: AllergenId[] = []): IngredientLine => ({
  name,
  quantity: "100 g",
  allergens,
  have: true,
});

const card = (...ingredients: IngredientLine[]) => ({ ingredients });

/** The union the check finds for one untagged ingredient name. */
const found = (name: string) => checkAllergens(card(line(name)), []).allergens;

describe("checkAllergens: the union", () => {
  it("adds the model's per-line declaration to the dictionary's matches", () => {
    const result = checkAllergens(card(line("cacahuetes"), line("mi salsa secreta", ["soy"])), []);

    expect(result.allergens).toEqual(["peanuts", "soy"]);
  });

  it("lists the union in the fixed allergen order, without repeats", () => {
    const result = checkAllergens(
      card(line("leche entera", ["milk"]), line("huevos", ["eggs"]), line("trigo")),
      [],
    );

    expect(result.allergens).toEqual(["gluten", "eggs", "milk"]);
  });

  it("finds an allergen the model forgot, so injected ingredients can't slip through", () => {
    expect(found("cacahuete tostado")).toEqual(["peanuts"]);
  });
});

describe("checkAllergens: dictionary matching", () => {
  it("ignores case and accents", () => {
    expect(found("SÉSAMO")).toEqual(["sesame"]);
    expect(found("sesamo")).toEqual(["sesame"]);
    expect(found("Mejillón")).toEqual(["molluscs"]);
  });

  it("handles simple plurals", () => {
    expect(found("gambas")).toEqual(["crustaceans"]);
    expect(found("mejillones")).toEqual(["molluscs"]);
    expect(found("nueces")).toEqual(["tree_nuts"]);
  });

  it("matches whole words only, with no fuzzy matching", () => {
    // "pan" must not fire inside "panceta", nor "apio" inside a longer word.
    expect(found("panceta")).toEqual([]);
    expect(found("leches")).toEqual(["milk"]);
    expect(found("lehce")).toEqual([]);
  });

  it("matches phrases, longest first", () => {
    expect(found("salsa de soja")).toEqual(["gluten", "soy"]);
    expect(found("mantequilla de cacahuete")).toEqual(["peanuts"]);
  });

  it("knows hidden-allergen compounds", () => {
    expect(found("pesto")).toEqual(["milk", "tree_nuts"]);
    expect(found("mayonesa")).toEqual(["eggs"]);
    expect(found("seitán")).toEqual(["gluten"]);
    expect(found("caldo de pollo")).toEqual(["celery"]);
    expect(found("chorizo")).toEqual(["soy", "milk"]);
  });
});

describe("checkAllergens: the exceptions list", () => {
  it("leche de coco is tree nuts, not milk", () => {
    expect(found("leche de coco")).toEqual(["tree_nuts"]);
  });

  it("leche de almendras is tree nuts, not milk", () => {
    expect(found("leche de almendras")).toEqual(["tree_nuts"]);
  });

  it("leche de soja is soy, not milk", () => {
    expect(found("leche de soja")).toEqual(["soy"]);
  });

  it("leche de avena is gluten, not milk", () => {
    expect(found("bebida de avena")).toEqual(["gluten"]);
    expect(found("leche de avena")).toEqual(["gluten"]);
  });

  it("leche de arroz is allergen-free", () => {
    expect(found("leche de arroz")).toEqual([]);
  });

  it("nuez moscada is a spice, not a tree nut", () => {
    expect(found("nuez moscada")).toEqual([]);
  });

  it("harina de arroz and harina de maíz have no gluten", () => {
    expect(found("harina de arroz")).toEqual([]);
    expect(found("harina de maíz")).toEqual([]);
  });

  it("manteca de cerdo is lard, not butter", () => {
    expect(found("manteca de cerdo")).toEqual([]);
  });

  it("tortilla de maíz has no egg", () => {
    expect(found("tortillas de maíz")).toEqual([]);
  });
});

describe("checkAllergens: longer phrases that override a shorter allergen term", () => {
  it.each([
    ["mantequilla de cacahuete", ["peanuts"]],
    ["crema de cacahuete", ["peanuts"]],
    ["mantequilla de almendras", ["tree_nuts"]],
    ["crema de almendras", ["tree_nuts"]],
    ["bebida de almendras", ["tree_nuts"]],
    ["harina de garbanzo", []],
    ["tortilla de trigo", ["gluten"]],
    ["pastilla de caldo", ["gluten", "celery"]],
    ["caldo de pescado", ["fish", "celery"]],
    ["nuez de Brasil", ["tree_nuts"]],
    ["jamón serrano", []],
  ] as const)("%s → %j", (name, expected) => {
    expect(found(name)).toEqual(expected);
  });
});

describe("checkAllergens: unrecognised lines", () => {
  it("counts lines that match neither the allergen terms nor the allergen-free list", () => {
    const result = checkAllergens(
      card(line("patatas"), line("aceite de oliva"), line("huevos"), line("kombu"), line("yuzu")),
      [],
    );

    expect(result.unrecognised).toBe(2);
  });

  it("lets an unrecognised line pass", () => {
    const result = checkAllergens(card(line("kombu")), ["gluten", "milk"]);

    expect(result.conflicts).toEqual([]);
  });
});

describe("checkAllergens: conflicts with the Allergy Profile", () => {
  it("reports each profile allergen the card contains", () => {
    const result = checkAllergens(card(line("huevos"), line("gambas"), line("queso")), [
      "crustaceans",
      "milk",
      "peanuts",
    ]);

    expect(result.conflicts).toEqual(["crustaceans", "milk"]);
  });

  it("has no conflicts with an empty profile", () => {
    expect(checkAllergens(card(line("cacahuetes")), []).conflicts).toEqual([]);
  });
});

describe("checkAllergens: qualifiers (row 7u)", () => {
  const lecheSinLactosa = line("leche sin lactosa", ["milk"]);

  it("milk-allergic + «leche sin lactosa» → conflict", () => {
    expect(checkAllergens(card(lecheSinLactosa), ["milk"]).conflicts).toEqual(["milk"]);
  });

  it("lactose-only + the same line tagged milk by the model → accepted", () => {
    expect(checkAllergens(card(lecheSinLactosa), ["lactose_intolerance"]).conflicts).toEqual([]);
  });

  it("lactose-intolerant + plain milk → conflict", () => {
    const result = checkAllergens(card(line("leche entera", ["milk"])), ["lactose_intolerance"]);

    expect(result.conflicts).toEqual(["milk"]);
  });

  it("both entries + «leche sin lactosa» → conflict", () => {
    const profile: AllergyProfile = ["milk", "lactose_intolerance"];

    expect(checkAllergens(card(lecheSinLactosa), profile).conflicts).toEqual(["milk"]);
  });

  it("«sin lactosa» only covers its own line", () => {
    const result = checkAllergens(card(lecheSinLactosa, line("queso curado")), [
      "lactose_intolerance",
    ]);

    expect(result.conflicts).toEqual(["milk"]);
  });

  it("«sin lactosa» qualifies only its own ingredient: the queso in «queso y leche sin lactosa» still conflicts", () => {
    const tagged = line("queso y leche sin lactosa", ["milk"]);
    const untagged = line("queso y leche sin lactosa");

    expect(checkAllergens(card(tagged), ["lactose_intolerance"]).conflicts).toEqual(["milk"]);
    expect(checkAllergens(card(untagged), ["lactose_intolerance"]).conflicts).toEqual(["milk"]);
  });

  it("«sin lactosa» after a later ingredient doesn't reach back over an earlier one", () => {
    const result = checkAllergens(card(line("leche y yogur sin lactosa", ["milk"])), [
      "lactose_intolerance",
    ]);

    expect(result.conflicts).toEqual(["milk"]);
  });

  it("«sin lactosa» still qualifies its ingredient across a describing word («leche entera sin lactosa»)", () => {
    const result = checkAllergens(card(line("leche entera sin lactosa", ["milk"])), [
      "lactose_intolerance",
    ]);

    expect(result.conflicts).toEqual([]);
  });

  it("a «sin lactosa» ingredient beside an allergen-free one → accepted", () => {
    const result = checkAllergens(card(line("tomate y leche sin lactosa", ["milk"])), [
      "lactose_intolerance",
    ]);

    expect(result.conflicts).toEqual([]);
  });

  it("«sin gluten» qualifies only its own ingredient: the pan in «pan y pasta sin gluten» still conflicts", () => {
    const result = checkAllergens(card(line("pan y pasta sin gluten")), ["gluten"]);

    expect(result.conflicts).toEqual(["gluten"]);
  });

  it("each ingredient keeps its own qualifier («pan sin gluten y leche sin lactosa»)", () => {
    const result = checkAllergens(card(line("pan sin gluten y leche sin lactosa", ["milk"])), [
      "gluten",
      "lactose_intolerance",
    ]);

    expect(result.conflicts).toEqual([]);
  });

  it("«pasta sin gluten» untagged → accepted for the gluten entry", () => {
    const result = checkAllergens(card(line("pasta sin gluten")), ["gluten"]);

    expect(result.conflicts).toEqual([]);
  });

  it("«pasta sin gluten» tagged gluten by the model → conflict", () => {
    const result = checkAllergens(card(line("pasta sin gluten", ["gluten"])), ["gluten"]);

    expect(result.conflicts).toEqual(["gluten"]);
  });

  it("«sin gluten» only covers gluten: other allergens on the line still conflict", () => {
    const result = checkAllergens(card(line("salsa de soja sin gluten")), ["gluten", "soy"]);

    expect(result.conflicts).toEqual(["soy"]);
  });

  it("honours no other «sin X»", () => {
    const result = checkAllergens(card(line("galletas sin huevo", ["eggs"])), ["eggs"]);

    expect(result.conflicts).toEqual(["eggs"]);
  });

  it("the displayed union still shows milk on a «sin lactosa» line and gluten on a «sin gluten» line", () => {
    const result = checkAllergens(card(lecheSinLactosa, line("pasta sin gluten")), [
      "lactose_intolerance",
      "gluten",
    ]);

    expect(result.allergens).toEqual(["gluten", "milk"]);
    expect(result.conflicts).toEqual([]);
  });
});
