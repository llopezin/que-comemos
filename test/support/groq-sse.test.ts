// There is no Groq SDK to read the canned bodies back through, so these pin
// them to the wire shapes in the spec's Research section.
import { describe, expect, it } from "vitest";
import {
  chunk,
  completionBody,
  createFakeGroqFetch,
  errorChunk,
  finalChunk,
  groqErrorResponse,
  streamBody,
} from "./groq-sse";

describe("completionBody", () => {
  it("puts the usage at the top level by default, with cached tokens inside prompt_tokens", () => {
    const body = completionBody({
      content: "{}",
      usage: { prompt: 1000, cached: 400, completion: 500 },
    });

    expect(body).toMatchObject({
      choices: [{ message: { role: "assistant", content: "{}" }, finish_reason: "stop" }],
      usage: {
        prompt_tokens: 1000,
        completion_tokens: 500,
        total_tokens: 1500,
        prompt_tokens_details: { cached_tokens: 400 },
      },
    });
  });

  it("can carry the usage in x_groq.usage instead", () => {
    const body = completionBody({ usage: { prompt: 10 }, usageIn: "x_groq" });

    expect(body.usage).toBeUndefined();
    expect(body.x_groq).toMatchObject({ usage: { prompt_tokens: 10 } });
  });
});

describe("streamBody", () => {
  it("frames each chunk as an SSE data line and ends with [DONE]", () => {
    const body = streamBody([
      chunk({ content: "Hola" }),
      chunk({ toolCalls: [{ index: 0, id: "call_1", name: "update_recipe", arguments: '{"a' }] }),
      finalChunk("tool_calls", { prompt: 5, completion: 2 }),
    ]);

    const frames = body.split("\n\n").filter((frame) => frame !== "");
    expect(frames.at(-1)).toBe("data: [DONE]");
    const data = frames
      .slice(0, -1)
      .map((frame) => JSON.parse(frame.replace(/^data: /, "")) as unknown);
    expect(data).toMatchObject([
      { choices: [{ delta: { content: "Hola" }, finish_reason: null }] },
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_1",
                  type: "function",
                  function: { name: "update_recipe", arguments: '{"a' },
                },
              ],
            },
          },
        ],
      },
      {
        choices: [{ delta: {}, finish_reason: "tool_calls" }],
        x_groq: { usage: { prompt_tokens: 5, completion_tokens: 2 } },
      },
    ]);
  });

  it("can leave out [DONE], as a cut stream would", () => {
    expect(streamBody([errorChunk("internal")], { done: false })).not.toContain("[DONE]");
  });
});

describe("groqErrorResponse", () => {
  it("sends { error: { message, type, code, failed_generation } } with a request id", async () => {
    const response = groqErrorResponse(400, {
      type: "invalid_request_error",
      code: "tool_use_failed",
      message: "bad",
      failedGeneration: "{",
    });

    expect(response.status).toBe(400);
    expect(response.headers.get("x-request-id")).toBe("req_groq_err");
    expect(await response.json()).toEqual({
      error: {
        message: "bad",
        type: "invalid_request_error",
        code: "tool_use_failed",
        failed_generation: "{",
      },
    });
  });
});

describe("createFakeGroqFetch", () => {
  it("records the method, headers and parsed body of each request", async () => {
    const fake = createFakeGroqFetch([() => new Response("{}")]);

    await fake.fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { authorization: "Bearer gsk-test" },
      body: JSON.stringify({ model: "m" }),
    });

    expect(fake.requests[0]).toMatchObject({ method: "POST", body: { model: "m" } });
    expect(fake.requests[0]?.headers.get("authorization")).toBe("Bearer gsk-test");
  });
});
