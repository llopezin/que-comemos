import { InMemorySpanExporter } from "@opentelemetry/sdk-trace";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApi } from "./api";
import { initTelemetry, type Telemetry } from "./telemetry";

describe("browser telemetry", () => {
  const realFetch = globalThis.fetch;
  let telemetry: Telemetry | undefined;

  afterEach(async () => {
    await telemetry?.shutdown();
    telemetry = undefined;
    globalThis.fetch = realFetch;
  });

  /** Stands in for the browser's fetch; records the headers each request carried. */
  function stubFetch(): Headers[] {
    const sent: Headers[] = [];
    globalThis.fetch = (_input, init) => {
      sent.push(new Headers(init?.headers));
      return Promise.resolve(Response.json({ status: "ok" }));
    };
    return sent;
  }

  /** The fetch span ends a little after the call settles, once its response clone is read. */
  async function finishedSpans(exporter: InMemorySpanExporter, count: number) {
    return vi.waitFor(async () => {
      await telemetry?.flush();
      const spans = exporter.getFinishedSpans();
      expect(spans).toHaveLength(count);
      return spans;
    });
  }

  it("parents the health fetch under ui.health and sends that trace in traceparent, without baggage", async () => {
    const sent = stubFetch();
    const exporter = new InMemorySpanExporter();
    telemetry = initTelemetry({ exporter });

    expect(await createApi().checkHealth()).toBe("ok");

    const spans = await finishedSpans(exporter, 2);
    const uiHealth = spans.find((span) => span.name === "ui.health");
    const fetchSpan = spans.find((span) => span.name !== "ui.health");
    expect(uiHealth).toBeDefined();
    expect(fetchSpan?.parentSpanContext?.spanId).toBe(uiHealth?.spanContext().spanId);

    const [headers] = sent;
    const traceId = uiHealth?.spanContext().traceId ?? "";
    const fetchSpanId = fetchSpan?.spanContext().spanId ?? "";
    expect(headers?.get("traceparent")).toBe(`00-${traceId}-${fetchSpanId}-01`);
    expect(headers?.has("baggage")).toBe(false);
  });
});
