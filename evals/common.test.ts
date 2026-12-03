import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/server/config";
import { evalAiClientConfig } from "./common";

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
});
