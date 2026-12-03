// Row 2, at the client API seam: Detener's abort ends the call as `aborted`
// and ends its `ui.proposals` span, which is not an error.
import { SpanStatusCode } from "@opentelemetry/api";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import { describe, expect, it } from "vitest";
import { createApi, type Fetch } from "./api";

const request = { ingredients: "garbanzos, espinacas", allergies: [] };

function abortError(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("This operation was aborted", "AbortError");
}

/** Never answers; rejects the way `fetch` does once the signal aborts. */
const hangingFetch: Fetch = (_input, init) =>
  new Promise((_resolve, reject) => {
    const signal = init?.signal;
    if (!signal) return;
    signal.addEventListener("abort", () => {
      reject(abortError(signal));
    });
  });

/** Answers 200 with an SSE body that never sends a frame and errors once the signal aborts. */
const stalledStreamFetch: Fetch = (_input, init) => {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const signal = init?.signal;
      signal?.addEventListener("abort", () => {
        controller.error(abortError(signal));
      });
    },
  });
  return Promise.resolve(
    new Response(body, { headers: { "content-type": "text/event-stream" } }),
  );
};

async function abortMidFlight(fetch: Fetch) {
  const exporter = new InMemorySpanExporter();
  const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
  const api = createApi(fetch, provider.getTracer("test"));
  const controller = new AbortController();

  const pending = api.proposeRecipes(request, controller.signal);
  await Promise.resolve();
  expect(exporter.getFinishedSpans()).toEqual([]);
  controller.abort();
  const outcome = await pending;
  await provider.forceFlush();

  return { outcome, spans: exporter.getFinishedSpans() };
}

describe("proposeRecipes aborted by Detener (row 2)", () => {
  it.each([
    ["before the response arrives", hangingFetch],
    ["while the stream is open", stalledStreamFetch],
  ])("ends as aborted %s, and ends the ui.proposals span without an error", async (_, fetch) => {
    const { outcome, spans } = await abortMidFlight(fetch);

    expect(outcome).toEqual({ type: "aborted" });
    expect(spans.map((span) => span.name)).toEqual(["ui.proposals"]);
    expect(spans[0]?.status.code).not.toBe(SpanStatusCode.ERROR);
  });
});
