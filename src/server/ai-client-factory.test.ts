import { describe, expect, it } from "vitest";
import { createFakeAiClient } from "../../test/support/fake-ai-client";
import { createAiClientFactory, MissingApiKeyError } from "./ai-client-factory";
import { loadConfig } from "./config";

describe("createAiClientFactory", () => {
  it("builds nothing until first used, so a keyless server can start", () => {
    const built: string[] = [];

    createAiClientFactory(loadConfig({}), (apiKey) => {
      built.push(apiKey);
      return createFakeAiClient([]);
    });

    expect(built).toEqual([]);
  });

  it("throws a typed missing_api_key error when first used without a key", () => {
    const factory = createAiClientFactory(loadConfig({}), () => createFakeAiClient([]));

    const error: unknown = (() => {
      try {
        factory();
      } catch (thrown: unknown) {
        return thrown;
      }
      return undefined;
    })();

    expect(error).toBeInstanceOf(MissingApiKeyError);
    expect(error).toMatchObject({ kind: "missing_api_key" });
    expect(String((error as Error).message)).toMatch(/ANTHROPIC_API_KEY/);
  });

  it("builds the client once, with the configured key", () => {
    const client = createFakeAiClient([]);
    const built: string[] = [];
    const factory = createAiClientFactory(
      loadConfig({ ANTHROPIC_API_KEY: "sk-test" }),
      (apiKey) => {
        built.push(apiKey);
        return client;
      },
    );

    expect(factory()).toBe(client);
    expect(factory()).toBe(client);
    expect(built).toEqual(["sk-test"]);
  });
});
