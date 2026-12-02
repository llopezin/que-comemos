import { describe, expect, it } from "vitest";
import { loadConfig } from "./config";

describe("loadConfig", () => {
  it("starts with no key and no OTLP endpoint", () => {
    const config = loadConfig({});

    expect(config.anthropicApiKey).toBeUndefined();
    expect(config.otlpEndpoint).toBeUndefined();
  });

  it("defaults to port 8787 in development", () => {
    const config = loadConfig({});

    expect(config.port).toBe(8787);
    expect(config.environment).toBe("development");
  });

  it("reads port, environment, key and OTLP endpoint from the env", () => {
    const config = loadConfig({
      PORT: "4000",
      NODE_ENV: "production",
      ANTHROPIC_API_KEY: "sk-test",
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://localhost:4318",
    });

    expect(config).toEqual({
      port: 4000,
      environment: "production",
      anthropicApiKey: "sk-test",
      otlpEndpoint: "http://localhost:4318",
    });
  });

  it("treats empty strings as unset", () => {
    const config = loadConfig({ ANTHROPIC_API_KEY: "", OTEL_EXPORTER_OTLP_ENDPOINT: "" });

    expect(config.anthropicApiKey).toBeUndefined();
    expect(config.otlpEndpoint).toBeUndefined();
  });

  it("rejects a port that is not a number", () => {
    expect(() => loadConfig({ PORT: "abc" })).toThrow(/PORT/);
  });

  it("rejects an unknown environment", () => {
    expect(() => loadConfig({ NODE_ENV: "staging" })).toThrow(/NODE_ENV/);
  });
});
