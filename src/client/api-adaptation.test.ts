// The client API's adaptRecipe: reads the chat SSE, passes the live events on,
// and resolves to one outcome inside a `ui.adaptation` span. It never throws.
import { SpanStatusCode } from "@opentelemetry/api";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import { describe, expect, it } from "vitest";
import { createFakeAiClient, type Script } from "../../test/support/fake-ai-client";
import { chatHangsAfterText, chatTextOnly, shownTortilla } from "../../test/support/scenarios";
import { testDeps } from "../../test/support/server-deps";
import { createApp } from "../server/app";
import { MissingApiKeyError } from "../server/ai-client-factory";
import type { AdaptationsRequest } from "../shared/adaptations";
import type { AdaptationLiveEvent } from "../shared/adaptations";
import { createApi, type Fetch } from "./api";

const request: AdaptationsRequest = {
  card: chatTextOnly.card,
  allergies: chatTextOnly.allergies,
  window: chatTextOnly.window,
  message: chatTextOnly.message,
};

/** A `fetch` into the in-process app, wired with the fake AI Client. */
function inProcess(scripts: readonly Script[], deps: Parameters<typeof testDeps>[0] = {}) {
  const ai = createFakeAiClient(scripts);
  const app = createApp(testDeps({ aiClientFactory: () => ai, ...deps }));
  // The client API only ever passes a path.
  const fetch: Fetch = async (input, init) =>
    app.request(new Request(new URL(input as string, "http://localhost"), init));
  return { ai, fetch };
}

/** Answers 200 with the given SSE frames, then closes. */
function sseFetch(...frames: string[]): Fetch {
  return () =>
    Promise.resolve(
      new Response(frames.join(""), { headers: { "content-type": "text/event-stream" } }),
    );
}

const frame = (event: string, data: unknown) =>
  `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

function setup(fetch: Fetch) {
  const exporter = new InMemorySpanExporter();
  const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
  const api = createApi(fetch, provider.getTracer("test"));
  const events: AdaptationLiveEvent[] = [];
  const onEvent = (event: AdaptationLiveEvent) => {
    events.push(event);
  };
  const spans = async () => {
    await provider.forceFlush();
    return exporter.getFinishedSpans();
  };
  return { api, events, onEvent, spans };
}

describe("api.adaptRecipe", () => {
  it("passes each text delta on and resolves to text_only, in a ui.adaptation span", async () => {
    const { fetch } = inProcess(chatTextOnly.scripts);
    const { api, events, onEvent, spans } = setup(fetch);

    const outcome = await api.adaptRecipe(request, new AbortController().signal, onEvent);

    expect(outcome).toEqual({ type: "text_only" });
    expect(events).toEqual([
      { type: "text", delta: "Sí, " },
      { type: "text", delta: "puedes congelarla " },
      { type: "text", delta: "ya cuajada." },
    ]);
    const [span] = await spans();
    expect(span?.name).toBe("ui.adaptation");
    expect(span?.status.code).not.toBe(SpanStatusCode.ERROR);
  });

  it("resolves to aborted when Detener aborts after text has arrived, with no error on the span", async () => {
    const { ai, fetch } = inProcess(chatHangsAfterText.scripts);
    const { api, events, onEvent, spans } = setup(fetch);
    const controller = new AbortController();

    const pending = api.adaptRecipe(request, controller.signal, onEvent);
    await expect.poll(() => events.length).toBe(1);
    controller.abort();

    expect(await pending).toEqual({ type: "aborted" });
    expect(ai.calls[0]?.signal.aborted).toBe(true);
    const [span] = await spans();
    expect(span?.status.code).not.toBe(SpanStatusCode.ERROR);
  });

  it("resolves to validation with the server's 400", async () => {
    const { fetch } = inProcess([]);
    const { api, onEvent } = setup(fetch);

    const outcome = await api.adaptRecipe(
      { ...request, message: "a".repeat(501) },
      new AbortController().signal,
      onEvent,
    );

    expect(outcome).toEqual({
      type: "validation",
      error: { error: "validation", field: "message", reason: "too_long", max: 500 },
    });
  });

  it("resolves to unavailable on the 503", async () => {
    const { fetch } = inProcess([], {
      aiClientFactory: () => {
        throw new MissingApiKeyError("ANTHROPIC_API_KEY");
      },
    });
    const { api, onEvent } = setup(fetch);

    expect(await api.adaptRecipe(request, new AbortController().signal, onEvent)).toEqual({
      type: "unavailable",
    });
  });

  it("resolves to usage_limit with its scope and resetAt on our 429", async () => {
    const resetAt = "2026-01-01T00:00:20.000Z";
    const fetch: Fetch = () =>
      Promise.resolve(
        Response.json({ error: "usage_limit", scope: "person", resetAt }, { status: 429 }),
      );
    const { api, onEvent } = setup(fetch);

    expect(await api.adaptRecipe(request, new AbortController().signal, onEvent)).toEqual({
      type: "usage_limit",
      scope: "person",
      resetAt,
    });
  });

  it("passes card_pending on and resolves to card when a card comes before done", async () => {
    const { api, events, onEvent } = setup(
      sseFetch(
        frame("text", { delta: "Te la paso a 6." }),
        frame("card_pending", {}),
        frame("card", { card: shownTortilla }),
        frame("done", {}),
      ),
    );

    const outcome = await api.adaptRecipe(request, new AbortController().signal, onEvent);

    expect(events).toEqual([{ type: "text", delta: "Te la paso a 6." }, { type: "card_pending" }]);
    expect(outcome).toEqual({ type: "card", card: shownTortilla });
  });

  it("resolves to not_applied when one comes before done", async () => {
    const { api, onEvent } = setup(
      sseFetch(
        frame("not_applied", { reason: "allergen", allergens: ["peanuts"] }),
        frame("done", {}),
      ),
    );

    expect(await api.adaptRecipe(request, new AbortController().signal, onEvent)).toEqual({
      type: "not_applied",
      reason: "allergen",
      allergens: ["peanuts"],
    });
  });

  it("resolves to the error event's kind", async () => {
    const { api, onEvent } = setup(sseFetch(frame("error", { kind: "timeout" })));

    expect(await api.adaptRecipe(request, new AbortController().signal, onEvent)).toEqual({
      type: "error",
      kind: "timeout",
    });
  });

  it("resolves to cut when the stream closes with no terminal event, marking the span", async () => {
    const { api, onEvent, spans } = setup(sseFetch(frame("text", { delta: "Sí, " })));

    expect(await api.adaptRecipe(request, new AbortController().signal, onEvent)).toEqual({
      type: "cut",
    });
    const [span] = await spans();
    expect(span?.status.code).toBe(SpanStatusCode.ERROR);
  });

  it("resolves to network when the request never reaches the server", async () => {
    const { api, onEvent } = setup(() => Promise.reject(new TypeError("Failed to fetch")));

    expect(await api.adaptRecipe(request, new AbortController().signal, onEvent)).toEqual({
      type: "network",
    });
  });
});
