// The adapter seam for the usage estimate (ADR 0006): Groq reports usage only
// at the end of a call, so an attempt that ends without it is estimated from
// characters ÷ 4 (rounded up), and the estimate is marked on its spans.
// Expected token counts come from what the fake fetch captured.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hangingResponse, stallingResponse } from "../../../test/support/anthropic-sse";
import { setUpGroqAdapter } from "../../../test/support/groq-adapter";
import {
  cannedCompletion,
  chunk,
  completionBody,
  finalChunk,
  groqSseResponse,
  streamBody,
  groqErrorResponse,
  jsonResponse,
  type CapturedGroqRequest,
} from "../../../test/support/groq-sse";
import type { AdaptRecipeInput, AiClientEvent, AiStream, ProposeRecipesInput } from "../ai-client";

const ESTIMATED = "quecomemos.usage.estimated";

const RECIPES_INPUT: ProposeRecipesInput = {
  ingredientList: "patatas, huevos",
  allergyProfile: ["gluten"],
};

const CHAT_INPUT: AdaptRecipeInput = {
  card: {
    name: "Tortilla de patatas",
    minutes: 40,
    servings: 4,
    ingredients: [{ name: "Huevos", quantity: "6 unidades", allergens: ["eggs"], have: true }],
    steps: ["Cuaja la tortilla."],
    allergens: ["eggs"],
  },
  allergyProfile: [],
  window: [],
  request: "Para 6 personas",
};

/**
 * 8 characters of reasoning, 12 of text, then a tool call whose arguments
 * arrive as 4 + 4: 28 characters received, 7 output tokens.
 */
const RECEIVED_CHUNKS = [
  chunk({ reasoning: "Quiere 6" }),
  chunk({ content: "La ajusto ya" }),
  chunk({ toolCalls: [{ index: 0, id: "call_1", name: "update_recipe", arguments: '{"na' }] }),
  chunk({ toolCalls: [{ index: 0, arguments: 'me":' }] }),
];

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

    it("charges a call that timed out before the response its request's size", async () => {
      const { client, requests } = setUpGroqAdapter([hangingResponse]);

      const call = settle(
        client.proposeRecipes(RECIPES_INPUT, { signal: new AbortController().signal }),
      );
      await vi.advanceTimersByTimeAsync(60_000);
      const { error } = await call;

      expect(error).toMatchObject({
        kind: "timeout",
        usage: { inputTokens: Math.ceil(messageChars(requests[0]) / 4), outputTokens: 0 },
      });
    });

    it("estimates a successful response that reports no usage, reasoning included", async () => {
      // 16 characters of content and 8 of reasoning: 6 output tokens.
      const body = completionBody({ content: '{"cards":[1234]}', reasoning: "abcdefgh" });
      delete body.usage;
      const { client, requests, spans } = setUpGroqAdapter([() => jsonResponse(body)]);

      const { events } = await settle(
        client.proposeRecipes(RECIPES_INPUT, { signal: new AbortController().signal }),
      );

      expect(events.at(-1)).toEqual({
        type: "done",
        stopReason: "end_turn",
        usage: {
          inputTokens: Math.ceil(messageChars(requests[0]) / 4),
          outputTokens: 6,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
        },
      });
      const finished = await spans();
      expect(finished.find((span) => span.name === "groq.attempt")?.attributes[ESTIMATED]).toBe(
        true,
      );
      expect(finished.find((span) => span.name.startsWith("chat "))?.attributes[ESTIMATED]).toBe(
        true,
      );
    });

    it("uses the usage a response reports, unmarked", async () => {
      const { client, spans } = setUpGroqAdapter([
        cannedCompletion({ content: "{}", usage: { prompt: 1000, completion: 500 } }),
      ]);

      const { events } = await settle(
        client.proposeRecipes(RECIPES_INPUT, { signal: new AbortController().signal }),
      );

      expect(events.at(-1)).toMatchObject({
        type: "done",
        usage: { inputTokens: 1000, outputTokens: 500 },
      });
      for (const span of await spans()) expect(span.attributes).not.toHaveProperty(ESTIMATED);
    });

    it("charges nothing for a request Groq answered with an error status", async () => {
      // Groq doesn't charge requests that return an error code.
      const { client, spans } = setUpGroqAdapter([
        () => groqErrorResponse(400, { type: "invalid_request_error" }),
      ]);

      const { error } = await settle(
        client.proposeRecipes(RECIPES_INPUT, { signal: new AbortController().signal }),
      );

      expect(error).toMatchObject({
        kind: "rejected_request",
        usage: { inputTokens: 0, outputTokens: 0 },
      });
      for (const span of await spans()) expect(span.attributes).not.toHaveProperty(ESTIMATED);
    });
  });

  describe("on a chat call", () => {
    it("charges a call aborted mid-stream what it received, reasoning included", async () => {
      const { client, requests, spans } = setUpGroqAdapter([
        stallingResponse(streamBody(RECEIVED_CHUNKS, { done: false })),
      ]);
      const controller = new AbortController();

      const call = settle(client.adaptRecipe(CHAT_INPUT, { signal: controller.signal }));
      await vi.advanceTimersByTimeAsync(1000);
      controller.abort();
      const { events, error } = await call;

      expect(events.map((event) => event.type)).toEqual(["text", "output_started"]);
      expect(error).toMatchObject({
        kind: "aborted",
        usage: {
          inputTokens: Math.ceil(messageChars(requests[0]) / 4),
          outputTokens: 7,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
        },
      });
      const finished = await spans();
      const attempt = finished.find((span) => span.name === "groq.attempt");
      const chat = finished.find((span) => span.name.startsWith("chat "));
      expect(attempt?.attributes[ESTIMATED]).toBe(true);
      expect(chat?.attributes[ESTIMATED]).toBe(true);
      expect(chat?.attributes["gen_ai.usage.output_tokens"]).toBe(7);
    });

    it("charges a call aborted before the response headers its request's size", async () => {
      const { client, requests, spans } = setUpGroqAdapter([hangingResponse]);
      const controller = new AbortController();

      const call = settle(client.adaptRecipe(CHAT_INPUT, { signal: controller.signal }));
      await vi.advanceTimersByTimeAsync(1000);
      controller.abort();
      const { error } = await call;

      expect(error).toMatchObject({
        kind: "aborted",
        usage: { inputTokens: Math.ceil(messageChars(requests[0]) / 4), outputTokens: 0 },
      });
      const chat = (await spans()).find((span) => span.name.startsWith("chat "));
      expect(chat?.attributes[ESTIMATED]).toBe(true);
    });

    it.each([
      ["stalled", stallingResponse(streamBody(RECEIVED_CHUNKS, { done: false }))],
      ["stream_interrupted", () => groqSseResponse(streamBody(RECEIVED_CHUNKS, { done: false }))],
    ])("charges a call that ends %s before usage arrives", async (kind, response) => {
      const { client, requests } = setUpGroqAdapter([response]);

      const call = settle(client.adaptRecipe(CHAT_INPUT, { signal: new AbortController().signal }));
      await vi.advanceTimersByTimeAsync(60_000);
      const { error } = await call;

      expect(error).toMatchObject({
        kind,
        usage: { inputTokens: Math.ceil(messageChars(requests[0]) / 4), outputTokens: 7 },
      });
    });

    it("estimates a stream that finishes without reporting usage", async () => {
      const ended = chunk({}, { finishReason: "tool_calls" });
      const { client, requests, spans } = setUpGroqAdapter([
        () => groqSseResponse(streamBody([...RECEIVED_CHUNKS, ended])),
      ]);

      const { events } = await settle(
        client.adaptRecipe(CHAT_INPUT, { signal: new AbortController().signal }),
      );

      expect(events.at(-1)).toMatchObject({
        type: "done",
        usage: { inputTokens: Math.ceil(messageChars(requests[0]) / 4), outputTokens: 7 },
      });
      const chat = (await spans()).find((span) => span.name.startsWith("chat "));
      expect(chat?.attributes[ESTIMATED]).toBe(true);
    });

    it("uses the usage the final chunk reports, unmarked", async () => {
      const { client, spans } = setUpGroqAdapter([
        () =>
          groqSseResponse(
            streamBody([
              ...RECEIVED_CHUNKS,
              finalChunk("tool_calls", { prompt: 1400, cached: 1200, completion: 300 }),
            ]),
          ),
      ]);

      const { events } = await settle(
        client.adaptRecipe(CHAT_INPUT, { signal: new AbortController().signal }),
      );

      expect(events.at(-1)).toEqual({
        type: "done",
        stopReason: "tool_use",
        usage: {
          inputTokens: 200,
          outputTokens: 300,
          cacheReadInputTokens: 1200,
          cacheCreationInputTokens: 0,
        },
      });
      for (const span of await spans()) expect(span.attributes).not.toHaveProperty(ESTIMATED);
    });
  });
});
