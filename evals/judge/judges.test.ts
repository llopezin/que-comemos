import { trace } from "@opentelemetry/api";
import { describe, expect, it } from "vitest";
import {
  createFakeAnthropicFetch,
  messageStreamBody,
  sseResponse,
} from "../../test/support/anthropic-sse";
import { cannedCompletion, createFakeGroqFetch } from "../../test/support/groq-sse";
import { cards } from "../../test/support/scenarios";
import { createJudgeFor, hasJudge } from "./judges";

const input = {
  criteria: ["coherent_steps"] as const,
  card: cards.tortilla,
  context: { ingredientList: "huevos" },
};
const scores = JSON.stringify({
  scores: [{ criterion: "coherent_steps", justification: "Bien.", score: 5 }],
});

describe("the judge for a model", () => {
  it("is the Groq judge for a Groq model and the Anthropic judge for a Claude one", async () => {
    const groq = createFakeGroqFetch([cannedCompletion({ content: scores })]);
    const anthropic = createFakeAnthropicFetch([
      () => sseResponse(messageStreamBody({ model: "claude-opus-5-5", text: scores })),
    ]);
    const judgeFor = createJudgeFor(
      { anthropicApiKey: "sk", groqApiKey: "gsk" },
      {
        tracerProvider: trace.getTracerProvider(),
        groqFetch: groq.fetch,
        anthropicFetch: anthropic.fetch,
      },
    );

    const onGroq = judgeFor("openai/gpt-oss-20b");
    const onClaude = judgeFor("claude-opus-5-5");
    await onGroq.judge(input, new AbortController().signal);
    await onClaude.judge(input, new AbortController().signal);

    expect(onGroq.model).toBe("openai/gpt-oss-20b");
    expect(groq.requests[0]?.body.model).toBe("openai/gpt-oss-20b");
    expect(onClaude.model).toBe("claude-opus-5-5");
    expect(anthropic.requests[0]?.body.model).toBe("claude-opus-5-5");
  });

  it("has a judge for Opus and the Groq models only", () => {
    expect(hasJudge("claude-opus-5-5")).toBe(true);
    expect(hasJudge("openai/gpt-oss-120b")).toBe(true);
    expect(hasJudge("openai/gpt-oss-20b")).toBe(true);
    expect(hasJudge("claude-sonnet-5-5")).toBe(false);
    expect(hasJudge("gpt-5")).toBe(false);
  });

  it("refuses a model outside the catalog", () => {
    const judgeFor = createJudgeFor({}, { tracerProvider: trace.getTracerProvider() });

    expect(() => judgeFor("gpt-5")).toThrow(/MODEL_CATALOG/);
  });
});
