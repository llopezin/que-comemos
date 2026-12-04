// The adapter seam for the usage estimate (ADR 0006): Groq reports usage only
// at the end of a call, so an attempt that ends without it is estimated from
// characters ÷ 4 (rounded up), and the estimate is marked on its spans.
// Expected token counts come from what the fake fetch captured.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hangingResponse } from "../../../test/support/anthropic-sse";
import { setUpGroqAdapter } from "../../../test/support/groq-adapter";
import type { CapturedGroqRequest } from "../../../test/support/groq-sse";
import type { AiClientEvent, AiStream, ProposeRecipesInput } from "../ai-client";

const ESTIMATED = "quecomemos.usage.estimated";

const RECIPES_INPUT: ProposeRecipesInput = {
  ingredientList: "patatas, huevos",
  allergyProfile: ["gluten"],
};

/** Characters of a captured request's messages. */
function messageChars(request: CapturedGroqRequest | undefined): number {
  const messages = request?.body.messages as { content: string }[];
  return messages.reduce((sum, message) => sum + message.content.length, 0);
}

async function settle(call: AiStream): Promise<{ events: AiClientEvent[]; error: unknown }> {
  const events: AiClientEvent[] = [];
  try {
    for await (const event of call) events.push(event);
    return { events, error: undefined };
  } catch (error) {
    return { events, error };
  }
}

describe("the Groq usage estimate", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("on a recipes call", () => {
    it("charges an aborted call its request's size, marked as estimated on both spans", async () => {
      const { client, requests, spans } = setUpGroqAdapter([hangingResponse]);
      const controller = new AbortController();

      const call = settle(client.proposeRecipes(RECIPES_INPUT, { signal: controller.signal }));
      await vi.advanceTimersByTimeAsync(5000);
      controller.abort();
      const { error } = await call;

      const inputTokens = Math.ceil(messageChars(requests[0]) / 4);
      expect(inputTokens).toBeGreaterThan(0);
      expect(error).toMatchObject({
        kind: "aborted",
        usage: {
          inputTokens,
          outputTokens: 0,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
        },
      });
      const finished = await spans();
      const attempt = finished.find((span) => span.name === "groq.attempt");
      const chat = finished.find((span) => span.name.startsWith("chat "));
      expect(attempt?.attributes[ESTIMATED]).toBe(true);
      expect(chat?.attributes[ESTIMATED]).toBe(true);
      expect(chat?.attributes["gen_ai.usage.input_tokens"]).toBe(inputTokens);
    });
  });
});
