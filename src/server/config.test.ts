import { describe, expect, it } from "vitest";
import { MODEL_CATALOG } from "./ai/config";
import { loadConfig } from "./config";

describe("loadConfig", () => {
  it("starts with no keys and no OTLP endpoint", () => {
    const config = loadConfig({});

    expect(config.anthropicApiKey).toBeUndefined();
    expect(config.groqApiKey).toBeUndefined();
    expect(config.otlpEndpoint).toBeUndefined();
  });

  it("defaults to port 8787 in development", () => {
    const config = loadConfig({});

    expect(config.port).toBe(8787);
    expect(config.environment).toBe("development");
  });

  it("reads port, environment, keys and OTLP endpoint from the env", () => {
    const config = loadConfig({
      PORT: "4000",
      NODE_ENV: "production",
      ANTHROPIC_API_KEY: "sk-test",
      GROQ_API_KEY: "gsk-test",
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://localhost:4318",
    });

    expect(config).toEqual({
      port: 4000,
      environment: "production",
      anthropicApiKey: "sk-test",
      groqApiKey: "gsk-test",
      otlpEndpoint: "http://localhost:4318",
      captureContent: false,
      ai: loadConfig({}).ai,
      ipFloor: { limit: 30, windowMs: 600_000 },
      usageLimit: { dailyUsd: 0.25, timeZone: "Europe/Madrid" },
    });
  });

  describe("the model catalog", () => {
    it.each(Object.keys(MODEL_CATALOG))("accepts %s for either route", (model) => {
      expect(() => loadConfig({ RECIPES_MODEL: model, ADAPTATION_MODEL: model })).not.toThrow();
    });

    it("refuses a RECIPES_MODEL with no price, so the server won't start", () => {
      expect(() => loadConfig({ RECIPES_MODEL: "claude-unpriced-1" })).toThrow(
        /RECIPES_MODEL.*claude-unpriced-1.*no price/,
      );
    });

    it("refuses an ADAPTATION_MODEL with no price, so the server won't start", () => {
      expect(() => loadConfig({ ADAPTATION_MODEL: "claude-unpriced-1" })).toThrow(
        /ADAPTATION_MODEL.*claude-unpriced-1.*no price/,
      );
    });
  });

  describe("content capture", () => {
    it("is off when the env does not ask for it", () => {
      expect(loadConfig({}).captureContent).toBe(false);
    });

    it("follows OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT outside production", () => {
      const config = loadConfig({
        NODE_ENV: "development",
        OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT: "true",
      });

      expect(config.captureContent).toBe(true);
    });

    it("is forced off in production even when the env asks for it", () => {
      const config = loadConfig({
        NODE_ENV: "production",
        OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT: "true",
      });

      expect(config.captureContent).toBe(false);
    });
  });

  it("strips trailing slashes from the OTLP endpoint", () => {
    const config = loadConfig({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector:4318//" });

    expect(config.otlpEndpoint).toBe("http://collector:4318");
  });

  it("treats empty strings as unset", () => {
    const config = loadConfig({
      ANTHROPIC_API_KEY: "",
      GROQ_API_KEY: "  ",
      OTEL_EXPORTER_OTLP_ENDPOINT: "",
    });

    expect(config.anthropicApiKey).toBeUndefined();
    expect(config.groqApiKey).toBeUndefined();
    expect(config.otlpEndpoint).toBeUndefined();
  });

  it("rejects a port that is not a number", () => {
    expect(() => loadConfig({ PORT: "abc" })).toThrow(/PORT/);
  });

  it("rejects an unknown environment", () => {
    expect(() => loadConfig({ NODE_ENV: "staging" })).toThrow(/NODE_ENV/);
  });
});
