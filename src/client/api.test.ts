import { context, trace } from "@opentelemetry/api";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  StackContextManager,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApi } from "./api";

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
