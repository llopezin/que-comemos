// The adapter seam for the Adaptation Chat on Groq (ADR 0006): the real Groq
// adapter's adaptRecipe, fed canned chat-completion chunks through its
// `fetch` option. Nothing here reaches the network.
import { SpanKind } from "@opentelemetry/api";
import { describe, expect, it } from "vitest";
import { stallingResponse } from "../../../test/support/anthropic-sse";
import { collect, points, setUpGroqAdapter, signal } from "../../../test/support/groq-adapter";
import {
  chunk,
  finalChunk,
  groqSseResponse,
  streamBody,
  usageBody,
  type CannedResponse,
} from "../../../test/support/groq-sse";
import {
  type AdaptRecipeInput,
  type AiClientEvent,
  type AiStream,
  type RecipeCard,
} from "../ai-client";
import {
  render,
  system,
  UPDATE_RECIPE_INPUT_SCHEMA,
  UPDATE_RECIPE_TOOL_DESCRIPTION,
} from "./prompts/adaptation";

const CARD: RecipeCard = {
  name: "Tortilla de patatas",
  minutes: 40,
  servings: 4,
  ingredients: [
    { name: "Huevos", quantity: "6 unidades", allergens: ["eggs"], have: true },
    { name: "Patatas", quantity: "600 g", allergens: [], have: true },
  ],
  steps: ["Pela las patatas.", "Cuaja la tortilla."],
  allergens: ["eggs"],
};

const UPDATED = {
  name: "Tortilla de patatas para 6",
  minutes: 45,
  servings: 6,
  ingredients: [
    { name: "Huevos", quantity: "9 unidades", allergens: ["eggs"], have: true },
    { name: "Patatas", quantity: "900 g", allergens: [], have: true },
  ],
  steps: ["Pela las patatas.", "Cuaja la tortilla."],
};

const INPUT: AdaptRecipeInput = {
  card: CARD,
  allergyProfile: ["milk"],
  window: [{ role: "person", text: "¿Cuánto tarda?" }],
  request: "Para 6 personas",
};

/** A JSON value split into fragments at the given offsets. */
function fragments(value: unknown, ...cuts: number[]): string[] {
  const json = JSON.stringify(value);
  const bounds = [0, ...cuts, json.length];
  return bounds.slice(1).map((end, i) => json.slice(bounds[i], end));
}

/** Two text deltas, then the `update_recipe` call in three argument fragments. */
const ADAPTED_CHUNKS = [
  chunk({ content: "La he ajustado " }),
  chunk({ content: "para 6 personas." }),
  chunk({ toolCalls: [{ index: 0, id: "call_1", name: "update_recipe", arguments: "" }] }),
  ...fragments(UPDATED, 10, 60).map((part) =>
    chunk({ toolCalls: [{ index: 0, arguments: part }] }),
  ),
];

const USAGE = { prompt: 1400, cached: 1200, completion: 300, reasoning: 40 };

function stream(chunks: Record<string, unknown>[], options?: { done?: boolean }): CannedResponse {
  return () => groqSseResponse(streamBody(chunks, options));
}

const adapted = stream([...ADAPTED_CHUNKS, finalChunk("tool_calls", USAGE)]);

describe("the Groq AI Client: adaptRecipe", () => {
  describe("on an Adaptation", () => {
    it("yields each text delta, then output_started, the assembled output and done with usage", async () => {
      const { client } = setUpGroqAdapter([adapted]);

      const events = await collect(client.adaptRecipe(INPUT, { signal: signal() }));

      expect(events).toEqual([
        { type: "text", delta: "La he ajustado " },
        { type: "text", delta: "para 6 personas." },
        { type: "output_started" },
        { type: "output", value: UPDATED },
        {
          type: "done",
          stopReason: "tool_use",
          usage: {
            inputTokens: 200,
            outputTokens: 300,
            cacheReadInputTokens: 1200,
            cacheCreationInputTokens: 0,
          },
        },
      ]);
    });

    it("posts one streamed request with the update_recipe tool, never forced nor strict", async () => {
      const { client, requests } = setUpGroqAdapter([adapted]);

      await collect(client.adaptRecipe(INPUT, { signal: signal() }));

      expect(requests).toHaveLength(1);
      const [request] = requests;
      expect(request?.method).toBe("POST");
      expect(request?.url).toBe("https://api.groq.com/openai/v1/chat/completions");
      expect(request?.headers.get("authorization")).toBe("Bearer gsk-test");
      expect(request?.body).toEqual({
        model: "openai/gpt-oss-120b",
        stream: true,
        messages: [
          { role: "system", content: system },
          { role: "user", content: render(INPUT) },
        ],
        tools: [
          {
            type: "function",
            function: {
              name: "update_recipe",
              description: UPDATE_RECIPE_TOOL_DESCRIPTION,
              parameters: UPDATE_RECIPE_INPUT_SCHEMA,
            },
          },
        ],
        tool_choice: "auto",
        parallel_tool_calls: false,
        max_completion_tokens: 3000,
        reasoning_effort: "low",
      });
    });

    it("never forces the tool, not even on a correction, and marks the correction", async () => {
      const { client, requests, spans } = setUpGroqAdapter([adapted]);

      await collect(
        client.adaptRecipe({ ...INPUT, correction: "servings: Required" }, { signal: signal() }),
      );

      expect(requests[0]?.body.tool_choice).toBe("auto");
      const chat = (await spans()).find((span) => span.name.startsWith("chat "));
      expect(chat?.attributes["quecomemos.repair"]).toBe("correction");
    });
  });

  describe("streaming live", () => {
    it("yields the first text delta while the upstream stream is still open", async () => {
      const { client } = setUpGroqAdapter([
        stallingResponse(streamBody([chunk({ content: "Hola" })], { done: false })),
      ]);
      const events = client.adaptRecipe(INPUT, { signal: signal() })[Symbol.asyncIterator]();

      const first = await events.next();

      expect(first.value).toEqual({ type: "text", delta: "Hola" });
      await events.return?.(undefined);
    });

    it("assembles a tool call whose first entry carries its name and arguments together", async () => {
      const [head, tail] = fragments(UPDATED, 25);
      const { client } = setUpGroqAdapter([
        stream([
          chunk({
            toolCalls: [{ index: 0, id: "call_1", name: "update_recipe", arguments: head }],
          }),
          chunk({ toolCalls: [{ index: 0, arguments: tail }] }),
          finalChunk("tool_calls", USAGE),
        ]),
      ]);

      const events = await collect(client.adaptRecipe(INPUT, { signal: signal() }));

      expect(events.slice(0, 2)).toEqual([
        { type: "output_started" },
        { type: "output", value: UPDATED },
      ]);
    });

    it("streams no text once the tool call has started", async () => {
      const { client } = setUpGroqAdapter([
        stream([
          chunk({ content: "Hecho." }),
          chunk({ toolCalls: [{ index: 0, id: "call_1", name: "update_recipe" }] }),
          chunk({ content: " Y algo más." }),
          chunk({ toolCalls: [{ index: 0, arguments: JSON.stringify(UPDATED) }] }),
          finalChunk("tool_calls", USAGE),
        ]),
      ]);

      const events = await collect(client.adaptRecipe(INPUT, { signal: signal() }));

      expect(events.map((event) => event.type)).toEqual([
        "text",
        "output_started",
        "output",
        "done",
      ]);
    });

    it("ignores a tool other than update_recipe and its arguments", async () => {
      const { client } = setUpGroqAdapter([
        stream([
          chunk({ content: "Vale." }),
          chunk({ toolCalls: [{ index: 0, id: "call_1", name: "other_tool", arguments: "{}" }] }),
          chunk({ toolCalls: [{ index: 1, id: "call_2", name: "update_recipe" }] }),
          chunk({ toolCalls: [{ index: 0, arguments: '{"x":1}' }] }),
          chunk({ toolCalls: [{ index: 1, arguments: JSON.stringify(UPDATED) }] }),
          finalChunk("tool_calls", USAGE),
        ]),
      ]);

      const events = await collect(client.adaptRecipe(INPUT, { signal: signal() }));

      expect(events.slice(0, 3)).toEqual([
        { type: "text", delta: "Vale." },
        { type: "output_started" },
        { type: "output", value: UPDATED },
      ]);
    });

    it("ends a text-only reply with done, and no output_started or output", async () => {
      const { client } = setUpGroqAdapter([
        stream([chunk({ content: "Sí, se puede congelar." }), finalChunk("stop", USAGE)]),
      ]);

      const events = await collect(client.adaptRecipe(INPUT, { signal: signal() }));

      expect(events).toMatchObject([
        { type: "text", delta: "Sí, se puede congelar." },
        { type: "done", stopReason: "end_turn" },
      ]);
    });

    it("never yields the reasoning", async () => {
      const { client } = setUpGroqAdapter([
        stream([
          chunk({ reasoning: "The person wants 6 servings." }),
          chunk({ reasoning: " Scale by 1.5." }),
          ...ADAPTED_CHUNKS,
          finalChunk("tool_calls", USAGE),
        ]),
      ]);

      const events = await collect(client.adaptRecipe(INPUT, { signal: signal() }));

      expect(events.slice(0, 3)).toEqual([
        { type: "text", delta: "La he ajustado " },
        { type: "text", delta: "para 6 personas." },
        { type: "output_started" },
      ]);
      expect(JSON.stringify(events)).not.toContain("Scale");
    });

    it("passes a tool call cut by length up raw, with max_tokens as its stop reason", async () => {
      const { client } = setUpGroqAdapter([
        stream([
          chunk({ toolCalls: [{ index: 0, id: "call_1", name: "update_recipe" }] }),
          chunk({ toolCalls: [{ index: 0, arguments: '{"name":"Tort' }] }),
          finalChunk("length", USAGE),
        ]),
      ]);

      const events = await collect(client.adaptRecipe(INPUT, { signal: signal() }));

      expect(events).toMatchObject([
        { type: "output_started" },
        { type: "output", value: '{"name":"Tort' },
        { type: "done", stopReason: "max_tokens" },
      ]);
    });

    it("reads a top-level usage on a final chunk with no choices", async () => {
      const usageOnly = {
        id: "chatcmpl_test_1",
        object: "chat.completion.chunk",
        model: "openai/gpt-oss-120b",
        choices: [],
        usage: usageBody({ prompt: 500, cached: 100, completion: 70 }),
      };
      const { client } = setUpGroqAdapter([
        stream([
          { ...chunk({ content: "Sí." }), usage: null },
          chunk({}, { finishReason: "stop" }),
          usageOnly,
        ]),
      ]);

      const events = await collect(client.adaptRecipe(INPUT, { signal: signal() }));

      expect(events.at(-1)).toEqual({
        type: "done",
        stopReason: "end_turn",
        usage: {
          inputTokens: 400,
          outputTokens: 70,
          cacheReadInputTokens: 100,
          cacheCreationInputTokens: 0,
        },
      });
    });
  });

  describe("telemetry", () => {
    it("records a streamed chat span on groq for the adaptation prompt, with one groq.attempt child", async () => {
      const { client, spans, collectMetrics } = setUpGroqAdapter([adapted]);

      await collect(client.adaptRecipe(INPUT, { signal: signal() }));

      const finished = await spans();
      expect(finished.map((span) => span.name).sort()).toEqual([
        "chat openai/gpt-oss-120b",
        "groq.attempt",
      ]);
      const chat = finished.find((span) => span.name === "chat openai/gpt-oss-120b");
      const attempt = finished.find((span) => span.name === "groq.attempt");
      expect(chat?.kind).toBe(SpanKind.CLIENT);
      expect(attempt?.parentSpanContext?.spanId).toBe(chat?.spanContext().spanId);
      // (200 × 0.33 + 1200 × 0.165 + 300 × 0.71) / 1e6, at the catalog's gpt-oss-120b prices.
      const cost = expect.closeTo(0.000477, 10) as unknown;
      expect(chat?.attributes).toEqual({
        ...SHARED_ATTRIBUTES,
        "gen_ai.request.max_tokens": 3000,
        "gen_ai.request.reasoning.level": "low",
        "gen_ai.request.stream": true,
        "gen_ai.output.type": "text",
        "gen_ai.prompt.name": "adaptation",
        "gen_ai.prompt.version": "adaptation@1",
        "quecomemos.repair": "initial",
        "gen_ai.response.id": "chatcmpl_test_1",
        "gen_ai.response.model": "openai/gpt-oss-120b",
        "gen_ai.response.finish_reasons": ["tool_use"],
        "gen_ai.usage.input_tokens": 1400,
        "gen_ai.usage.output_tokens": 300,
        "gen_ai.usage.cache_read.input_tokens": 1200,
        "gen_ai.usage.cache_write.input_tokens": 0,
        "quecomemos.attempt": 1,
        "quecomemos.cost.estimated": cost,
        // The fake fetch answers 2 s after the call starts.
        "gen_ai.response.time_to_first_chunk": 2,
      });
      expect(attempt?.attributes).toMatchObject({
        "http.response.status_code": 200,
        "quecomemos.stream.phase": "done",
        "quecomemos.cost.estimated": cost,
      });
      const metrics = await collectMetrics();
      expect(points(metrics, "quecomemos.gen_ai.cost")[0]?.value).toBeCloseTo(0.000477, 10);
      expect(points(metrics, "gen_ai.client.inference.time_to_first_chunk")[0]?.attributes).toEqual(
        SHARED_ATTRIBUTES,
      );
    });

    it("never puts the request, the card or the Allergy Profile in spans", async () => {
      const { client, spans } = setUpGroqAdapter([adapted]);

      await collect(client.adaptRecipe(INPUT, { signal: signal() }));

      const recorded = JSON.stringify((await spans()).map((span) => span.attributes));
      for (const secret of ["Para 6 personas", "Tortilla", "milk", "Cuánto"]) {
        expect(recorded).not.toContain(secret);
      }
    });
  });
});

const SHARED_ATTRIBUTES = {
  "gen_ai.operation.name": "chat",
  "gen_ai.provider.name": "groq",
  "gen_ai.request.model": "openai/gpt-oss-120b",
};

/** Reads a call to its end, keeping the events that arrived before any error. */
async function settle(call: AiStream): Promise<{ events: AiClientEvent[]; error: unknown }> {
  const events: AiClientEvent[] = [];
  try {
    for await (const event of call) events.push(event);
    return { events, error: undefined };
  } catch (error) {
    return { events, error };
  }
}
