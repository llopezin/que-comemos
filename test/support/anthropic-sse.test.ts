// The canned bodies must parse the way real Messages API streams do, so each
// is read back through the real Anthropic SDK.
import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import {
  createFakeAnthropicFetch,
  messageStreamBody,
  sseResponse,
  type CannedMessage,
} from "./anthropic-sse";

async function readBack(message: CannedMessage) {
  const fake = createFakeAnthropicFetch([() => sseResponse(messageStreamBody(message))]);
  const anthropic = new Anthropic({ apiKey: "sk-test", fetch: fake.fetch, maxRetries: 0 });
  const stream = anthropic.messages.stream({
    model: "claude-haiku-5-5",
    max_tokens: 100,
    messages: [{ role: "user", content: "hola" }],
  });
  const jsonDeltas: string[] = [];
  stream.on("inputJson", (partial) => jsonDeltas.push(partial));
  return { message: await stream.finalMessage(), jsonDeltas };
}

describe("messageStreamBody", () => {
  it("still streams a plain text message from `text`", async () => {
    const { message } = await readBack({ text: ["Hola, ", "mundo."] });

    expect(message.content).toMatchObject([{ type: "text", text: "Hola, mundo." }]);
    expect(message.stop_reason).toBe("end_turn");
  });

  it("streams text blocks mixed with tool_use blocks whose JSON arrives in input_json_delta chunks", async () => {
    const card = { name: "Tortilla", servings: 6 };
    const json = JSON.stringify(card);

    const { message, jsonDeltas } = await readBack({
      content: [
        { type: "text", text: ["La hago ", "para 6."] },
        {
          type: "tool_use",
          id: "toolu_test_1",
          name: "update_recipe",
          partialJson: [json.slice(0, 7), json.slice(7, 15), json.slice(15)],
        },
      ],
      stopReason: "tool_use",
      usage: { input: 50, output: 30 },
    });

    expect(message.content).toMatchObject([
      { type: "text", text: "La hago para 6." },
      { type: "tool_use", id: "toolu_test_1", name: "update_recipe", input: card },
    ]);
    expect(jsonDeltas).toEqual([json.slice(0, 7), json.slice(7, 15), json.slice(15)]);
    expect(message.stop_reason).toBe("tool_use");
    expect(message.usage.output_tokens).toBe(30);
  });

  it("can send a tool_use block's JSON that never parses", async () => {
    const body = messageStreamBody({
      content: [{ type: "tool_use", name: "update_recipe", partialJson: ['{"name": "Tor'] }],
      stopReason: "max_tokens",
    });

    expect(body).toContain('"type":"input_json_delta","partial_json":"{\\"name\\": \\"Tor"');
  });
});
