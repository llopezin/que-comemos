import { context, trace } from "@opentelemetry/api";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  StackContextManager,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApi, type Fetch } from "./api";

/** An SSE response whose body arrives in the given chunks. */
function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

const card = {
  name: "Tortilla",
  minutes: 30,
  servings: 2,
  ingredients: [{ name: "huevos", quantity: "4 unidades", allergens: ["eggs"], have: true }],
  steps: ["Bate los huevos.", "Cuájalos."],
  allergens: ["eggs"],
};

const request = { ingredients: "huevos, patatas", allergies: ["peanuts" as const] };

describe("proposeRecipes", () => {
  it("posts the list and profile as JSON with the caller's signal", async () => {
    const sent: { url: unknown; init: RequestInit | undefined }[] = [];
    const fetch: Fetch = (url, init) => {
      sent.push({ url, init });
      return Promise.resolve(sseResponse(["event: no_safe_recipes\ndata: {}\n\n"]));
    };
    const signal = new AbortController().signal;

    await createApi(fetch).proposeRecipes(request, signal);

    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe("/api/proposals");
    expect(sent[0]?.init?.method).toBe("POST");
    expect(sent[0]?.init?.signal).toBe(signal);
    expect(JSON.parse(sent[0]?.init?.body as string)).toEqual(request);
  });

  it("returns the result event, even when its frame is split across chunks", async () => {
    const frame = `event: result\ndata: ${JSON.stringify({ cards: [card], discarded: 0 })}\n\n`;
    const api = createApi(() =>
      Promise.resolve(sseResponse([frame.slice(0, 7), frame.slice(7, 40), frame.slice(40)])),
    );

    expect(await api.proposeRecipes(request, new AbortController().signal)).toEqual({
      type: "result",
      cards: [card],
      discarded: 0,
    });
  });

  it("returns the server's validation answer", async () => {
    const body = { error: "validation", field: "ingredients", reason: "too_long", max: 1000 };
    const api = createApi(() => Promise.resolve(Response.json(body, { status: 400 })));

    expect(await api.proposeRecipes(request, new AbortController().signal)).toEqual({
      type: "validation",
      error: body,
    });
  });

  it("returns unavailable on the server's 503", async () => {
    const api = createApi(() =>
      Promise.resolve(Response.json({ error: "ai_unavailable" }, { status: 503 })),
    );

    expect(await api.proposeRecipes(request, new AbortController().signal)).toEqual({
      type: "unavailable",
    });
  });

  it("returns network when the request never reaches the server", async () => {
    const api = createApi(() => Promise.reject(new TypeError("fetch failed")));

    expect(await api.proposeRecipes(request, new AbortController().signal)).toEqual({
      type: "network",
    });
  });

  it.each([
    ["the stream closes with no terminal event", () => sseResponse([": keep-alive\n\n"])],
    ["the server fails without SSE", () => new Response("Internal Server Error", { status: 500 })],
    ["a 503 that isn't ours", () => new Response("Service Unavailable", { status: 503 })],
  ])("returns cut when %s", async (_case, response) => {
    const api = createApi(() => Promise.resolve(response()));

    expect(await api.proposeRecipes(request, new AbortController().signal)).toEqual({
      type: "cut",
    });
  });

  it("returns our 429 as usage_limit with its scope and resetAt, and never retries it", async () => {
    let calls = 0;
    const body = { error: "usage_limit", scope: "ip", resetAt: "2026-01-01T00:00:20.000Z" };
    const api = createApi(() => {
      calls++;
      return Promise.resolve(Response.json(body, { status: 429 }));
    });

    expect(await api.proposeRecipes(request, new AbortController().signal)).toEqual({
      type: "usage_limit",
      scope: "ip",
      resetAt: "2026-01-01T00:00:20.000Z",
    });
    expect(calls).toBe(1);
  });

  it("reads a 429 that isn't ours as a cut", async () => {
    const api = createApi(() => Promise.resolve(new Response("busy", { status: 429 })));

    expect(await api.proposeRecipes(request, new AbortController().signal)).toEqual({
      type: "cut",
    });
  });

  it("starts the fetch inside a ui.proposals span, ended once the call settles", async () => {
    const exporter = new InMemorySpanExporter();
    const provider = new TracerProvider({
      spanProcessors: [new SimpleSpanProcessor({ exporter })],
    });
    context.setGlobalContextManager(new StackContextManager().enable());
    try {
      const activeAtFetch: (string | undefined)[] = [];
      const api = createApi(() => {
        activeAtFetch.push(trace.getActiveSpan()?.spanContext().spanId);
        return Promise.resolve(sseResponse(["event: no_safe_recipes\ndata: {}\n\n"]));
      }, provider.getTracer("test"));

      await api.proposeRecipes(request, new AbortController().signal);
      await provider.forceFlush();

      const spans = exporter.getFinishedSpans();
      expect(spans.map((span) => span.name)).toEqual(["ui.proposals"]);
      expect(activeAtFetch).toEqual([spans[0]?.spanContext().spanId]);
    } finally {
      context.disable();
    }
  });
});

describe("checkHealth", () => {
  it("asks GET /api/health and reports ok on a 200", async () => {
    const urls: unknown[] = [];
    const api = createApi((input) => {
      urls.push(input);
      return Promise.resolve(Response.json({ status: "ok" }));
    });

    expect(await api.checkHealth()).toBe("ok");
    expect(urls).toEqual(["/api/health"]);
  });

  it("reports unreachable on a non-200", async () => {
    const api = createApi(() => Promise.resolve(new Response("down", { status: 503 })));

    expect(await api.checkHealth()).toBe("unreachable");
  });

  it("reports unreachable on a network error", async () => {
    const api = createApi(() => Promise.reject(new TypeError("fetch failed")));

    expect(await api.checkHealth()).toBe("unreachable");
  });

  describe("tracing", () => {
    const exporter = new InMemorySpanExporter();
    const provider = new TracerProvider({
      spanProcessors: [new SimpleSpanProcessor({ exporter })],
    });
    const tracer = provider.getTracer("test");

    beforeAll(() => {
      context.setGlobalContextManager(new StackContextManager().enable());
    });
    afterAll(() => {
      context.disable();
    });

    it("starts the fetch synchronously inside a ui.health span, ended once the call settles", async () => {
      const activeAtFetch: (string | undefined)[] = [];
      const api = createApi(() => {
        activeAtFetch.push(trace.getActiveSpan()?.spanContext().spanId);
        return Promise.resolve(Response.json({ status: "ok" }));
      }, tracer);

      await api.checkHealth();
      await provider.forceFlush();

      const spans = exporter.getFinishedSpans();
      expect(spans.map((span) => span.name)).toEqual(["ui.health"]);
      expect(activeAtFetch).toEqual([spans[0]?.spanContext().spanId]);
    });

    it("marks the ui.health span as an error when the server is unreachable", async () => {
      exporter.reset();
      const api = createApi(() => Promise.resolve(new Response("down", { status: 503 })), tracer);

      await api.checkHealth();
      await provider.forceFlush();

      expect(exporter.getFinishedSpans().map((span) => [span.name, span.status.code])).toEqual([
        ["ui.health", 2],
      ]);
    });
  });
});
