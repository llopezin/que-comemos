import { describe, expect, it } from "vitest";
import type { AiClient } from "../src/server/ai-client";
import { loadConfig, type Config } from "../src/server/config";
import { createFakeAiClient, done, output } from "../test/support/fake-ai-client";
import { cards } from "../test/support/scenarios";
import {
  createEvalAiClientFor,
  evalAiClientConfig,
  missingApiKeys,
  uncataloguedModel,
} from "./common";

const models = { recipes: "claude-haiku-5-5", chat: "claude-sonnet-5-5" };

describe("the eval AI Client's config", () => {
  it("keeps content capture off even when .env turns it on", () => {
    const app = loadConfig({ OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT: "true" });
    expect(app.captureContent).toBe(true);

    expect(evalAiClientConfig(app, models).captureContent).toBe(false);
  });

  it("uses the Eval Run's model per route", () => {
    const config = evalAiClientConfig(loadConfig({}), models);

    expect(config.ai.recipesModel).toBe("claude-haiku-5-5");
    expect(config.ai.adaptationModel).toBe("claude-sonnet-5-5");
  });

  it("waits out a retry-after up to 2 minutes, where the app gives up past 10 s", () => {
    const app = loadConfig({});
    const config = evalAiClientConfig(app, models);

    expect(app.ai.retry.retryAfterCapMs).toBe(10_000);
    expect(config.ai.retry).toEqual({ ...app.ai.retry, retryAfterCapMs: 120_000 });
  });
});

describe("the key check", () => {
  it("asks only for the keys of the providers the models use", () => {
    const groqOnly = ["openai/gpt-oss-120b", "openai/gpt-oss-20b"];

    expect(missingApiKeys({ GROQ_API_KEY: "gsk" }, groqOnly)).toEqual([]);
    expect(missingApiKeys({ ANTHROPIC_API_KEY: "sk" }, groqOnly)).toEqual(["GROQ_API_KEY"]);
    expect(missingApiKeys({}, ["claude-opus-5-5"])).toEqual(["ANTHROPIC_API_KEY"]);
  });

  it("names every missing key once, and treats a blank key as missing", () => {
    const mixed = ["claude-sonnet-5-5", "openai/gpt-oss-120b", "claude-opus-5-5"];

    expect(missingApiKeys({ GROQ_API_KEY: "  " }, mixed)).toEqual([
      "ANTHROPIC_API_KEY",
      "GROQ_API_KEY",
    ]);
  });
});

describe("the catalog check", () => {
  it("accepts a catalogued model and refuses any other with a Spanish usage error", () => {
    expect(uncataloguedModel("--judge", "openai/gpt-oss-120b")).toBeUndefined();

    const error = uncataloguedModel("--model-chat", "gpt-5");
    expect(error).toContain("--model-chat");
    expect(error).toContain("«gpt-5»");
    expect(error).toContain("no está en el catálogo de modelos");
    expect(error).toContain("openai/gpt-oss-120b");
    expect(error).toContain("claude-opus-5-5");
  });
});

describe("the eval AI Client", () => {
  it("routes each route to its model's provider, through the app's router", async () => {
    const built: string[] = [];
    const configs: Config[] = [];
    const fake =
      (provider: string) =>
      (apiKey: string, builtConfig: Config): AiClient => {
        built.push(`${provider}:${apiKey}`);
        configs.push(builtConfig);
        return createFakeAiClient([[output({ cards: [cards.tortilla] }), done()]]);
      };
    const config = loadConfig({ GROQ_API_KEY: "gsk", ANTHROPIC_API_KEY: "sk" });
    const aiClientFor = createEvalAiClientFor(config, {
      anthropic: fake("anthropic"),
      groq: fake("groq"),
    });

    const client = aiClientFor({ recipes: "openai/gpt-oss-120b", chat: "claude-haiku-5-5" });

    expect(built).toEqual(["groq:gsk"]);
    expect(configs[0]?.ai).toMatchObject({
      recipesModel: "openai/gpt-oss-120b",
      adaptationModel: "claude-haiku-5-5",
    });
    expect(configs[0]?.captureContent).toBe(false);
    const events = [];
    for await (const event of client.proposeRecipes(
      { ingredientList: "huevos", allergyProfile: [] },
      { signal: new AbortController().signal },
    )) {
      events.push(event.type);
    }
    expect(events).toContain("done");
    expect(built).toEqual(["groq:gsk"]);
  });
});
