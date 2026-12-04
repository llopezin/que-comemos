import { describe, expect, it } from "vitest";
import { createLogger } from "./logger";

function captureLogger() {
  const lines: string[] = [];
  const logger = createLogger({
    destination: { write: (chunk: string) => void lines.push(chunk) },
  });
  return { logger, output: () => lines.join("") };
}

describe("createLogger", () => {
  it("writes one JSON object per line", () => {
    const { logger, output } = captureLogger();

    logger.info({ port: 8787 }, "server listening");
    logger.warn({ attempt: 2 }, "retrying");

    const records = output()
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(records).toMatchObject([
      { level: "info", port: 8787, msg: "server listening" },
      { level: "warn", attempt: 2, msg: "retrying" },
    ]);
  });

  it("redacts auth headers and the API keys", () => {
    const { logger, output } = captureLogger();

    logger.info(
      {
        req: {
          headers: {
            authorization: "Bearer secret-bearer-token",
            "x-api-key": "sk-ant-header-key",
            cookie: "qc_pid=secret-cookie",
          },
        },
        config: { anthropicApiKey: "sk-ant-config-key", groqApiKey: "gsk-config-key" },
        anthropicApiKey: "sk-ant-top-level-key",
        groqApiKey: "gsk-top-level-key",
      },
      "request",
    );

    const text = output();
    expect(text).not.toContain("secret-bearer-token");
    expect(text).not.toContain("sk-ant-header-key");
    expect(text).not.toContain("secret-cookie");
    expect(text).not.toContain("sk-ant-config-key");
    expect(text).not.toContain("sk-ant-top-level-key");
    expect(text).not.toContain("gsk-config-key");
    expect(text).not.toContain("gsk-top-level-key");
    expect(JSON.parse(text)).toMatchObject({ msg: "request" });
  });

  it("redacts the Allergy Profile, the Ingredient List and chat messages, top-level or nested", () => {
    const { logger, output } = captureLogger();

    logger.info(
      {
        ingredients: "secret-ingredients",
        allergies: ["secret-allergy"],
        messages: [{ content: "secret-message" }],
        body: {
          ingredients: "nested-ingredients",
          allergies: ["nested-allergy"],
          messages: ["nested-message"],
        },
      },
      "proposal",
    );

    const text = output();
    for (const secret of ["secret-", "nested-"]) expect(text).not.toContain(secret);
    expect(JSON.parse(text)).toMatchObject({ msg: "proposal", ingredients: "[Redacted]" });
  });

  it("redacts the chat request's card, window and message, top-level or in a body", () => {
    const { logger, output } = captureLogger();

    logger.info(
      {
        card: { name: "secret-card" },
        window: [{ role: "person", text: "secret-window" }],
        message: "secret-message",
        body: {
          card: { name: "nested-card" },
          window: [{ role: "assistant", text: "nested-window" }],
          message: "nested-message",
        },
      },
      "adaptation",
    );

    const text = output();
    for (const secret of ["secret-", "nested-"]) expect(text).not.toContain(secret);
    expect(JSON.parse(text)).toMatchObject({ msg: "adaptation", message: "[Redacted]" });
  });

  it("keeps an error's message: only the chat request's message is redacted", () => {
    const { logger, output } = captureLogger();

    logger.error({ err: new Error("upstream closed") }, "request failed");

    expect(JSON.parse(output())).toMatchObject({ err: { message: "upstream closed" } });
  });
});
