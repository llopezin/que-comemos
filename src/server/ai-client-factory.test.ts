import { describe, expect, it } from "vitest";
import { createFakeAiClient, type FakeAiClient } from "../../test/support/fake-ai-client";
import { profiles, shownTortilla, success } from "../../test/support/scenarios";
import type { AdaptRecipeInput, ProposeRecipesInput } from "./ai-client";
import { createAiClientFactory, MissingApiKeyError } from "./ai-client-factory";
import type { ModelProvider } from "./ai/config";
import { loadConfig, type Env } from "./config";

const GROQ_MODEL = "openai/gpt-oss-120b";

const recipesInput: ProposeRecipesInput = {
  ingredientList: success.ingredients,
  allergyProfile: profiles.none,
};
const adaptInput: AdaptRecipeInput = {
  card: shownTortilla,
  allergyProfile: profiles.none,
  window: [],
  request: "sin cebolla",
};
const options = { signal: new AbortController().signal };

/** A factory over `env`, with a fake client per provider and a record of each build. */
function routerOver(env: Env) {
  const config = loadConfig(env);
  const clients: Record<ModelProvider, FakeAiClient> = {
    anthropic: createFakeAiClient([[], []]),
    groq: createFakeAiClient([[], []]),
  };
  const built: { provider: ModelProvider; apiKey: string }[] = [];
  const factory = createAiClientFactory(config, {
    anthropic: (apiKey) => {
      built.push({ provider: "anthropic", apiKey });
      return clients.anthropic;
    },
    groq: (apiKey) => {
      built.push({ provider: "groq", apiKey });
      return clients.groq;
    },
  });
  return { config, factory, clients, built };
}

function thrownBy(call: () => unknown): unknown {
  try {
    call();
  } catch (error: unknown) {
    return error;
  }
  return undefined;
}

describe("createAiClientFactory", () => {
  it("builds nothing until first used, so a keyless server can start", () => {
    const { built } = routerOver({});

    expect(built).toEqual([]);
  });

  it("builds only the provider of the route being called, with its key", () => {
    const { config, factory, built } = routerOver({
      RECIPES_MODEL: GROQ_MODEL,
      ANTHROPIC_API_KEY: "sk-test",
      GROQ_API_KEY: "gsk-test",
    });

    factory(config.ai.recipesModel);

    expect(built).toEqual([{ provider: "groq", apiKey: "gsk-test" }]);
  });

  it("builds each provider once, however many calls and routes use it", () => {
    const { config, factory, built } = routerOver({
      RECIPES_MODEL: GROQ_MODEL,
      ADAPTATION_MODEL: GROQ_MODEL,
      GROQ_API_KEY: "gsk-test",
    });

    factory(config.ai.recipesModel).proposeRecipes(recipesInput, options);
    factory(config.ai.adaptationModel).adaptRecipe(adaptInput, options);
    factory(config.ai.recipesModel);

    expect(built).toEqual([{ provider: "groq", apiKey: "gsk-test" }]);
  });

  it("sends proposeRecipes to the recipes model's provider and adaptRecipe to the chat model's", () => {
    const { config, factory, clients } = routerOver({
      RECIPES_MODEL: GROQ_MODEL,
      ANTHROPIC_API_KEY: "sk-test",
      GROQ_API_KEY: "gsk-test",
    });
    const client = factory(config.ai.recipesModel);

    client.proposeRecipes(recipesInput, options);
    client.adaptRecipe(adaptInput, options);

    expect(clients.groq.calls.map((call) => call.method)).toEqual(["proposeRecipes"]);
    expect(clients.anthropic.calls.map((call) => call.method)).toEqual(["adaptRecipe"]);
  });

  it("builds the other route's provider only when that route's method is called", () => {
    const { config, factory, built } = routerOver({
      RECIPES_MODEL: GROQ_MODEL,
      ANTHROPIC_API_KEY: "sk-test",
      GROQ_API_KEY: "gsk-test",
    });

    const client = factory(config.ai.recipesModel);
    client.proposeRecipes(recipesInput, options);
    expect(built.map((b) => b.provider)).toEqual(["groq"]);

    client.adaptRecipe(adaptInput, options);
    expect(built.map((b) => b.provider)).toEqual(["groq", "anthropic"]);
  });

  it("names GROQ_API_KEY when a Groq route is used without it", () => {
    const { config, factory, built } = routerOver({
      RECIPES_MODEL: GROQ_MODEL,
      ANTHROPIC_API_KEY: "sk-test",
    });

    const error = thrownBy(() => factory(config.ai.recipesModel));

    expect(error).toBeInstanceOf(MissingApiKeyError);
    expect(error).toMatchObject({ kind: "missing_api_key", variable: "GROQ_API_KEY" });
    expect((error as Error).message).toMatch(/GROQ_API_KEY/);
    expect(built).toEqual([]);
  });

  it("names ANTHROPIC_API_KEY when a Claude route is used without it, even with a Groq key", () => {
    const { config, factory } = routerOver({
      RECIPES_MODEL: GROQ_MODEL,
      GROQ_API_KEY: "gsk-test",
    });

    expect(factory(config.ai.recipesModel)).toBeDefined();
    const error = thrownBy(() => factory(config.ai.adaptationModel));

    expect(error).toMatchObject({ kind: "missing_api_key", variable: "ANTHROPIC_API_KEY" });
    expect((error as Error).message).toMatch(/ANTHROPIC_API_KEY/);
  });
});
