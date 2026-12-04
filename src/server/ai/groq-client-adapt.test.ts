// The adapter seam for the Adaptation Chat on Groq (ADR 0006): the real Groq
// adapter's adaptRecipe, fed canned chat-completion chunks through its
// `fetch` option. Nothing here reaches the network.
import { describe, expect, it } from "vitest";
import { collect, setUpGroqAdapter, signal } from "../../../test/support/groq-adapter";
import {
  chunk,
  finalChunk,
  groqSseResponse,
  streamBody,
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
  });
});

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
