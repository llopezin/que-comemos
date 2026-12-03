import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

/**
 * The checks that prove a Vitest project runs offline. Each project calls this
 * from one of its own test files, so the setup is proven in every environment.
 */
export function describeOfflineGuard(): void {
  describe("offline test setup", () => {
    let server: Server | undefined;

    afterEach(async () => {
      if (server === undefined) return;
      const closing = server;
      server = undefined;
      await new Promise<void>((resolve, reject) => {
        closing.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
    });

    async function startLoopbackServer(body: string): Promise<string> {
      const started = createServer((_req, res) => {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end(body);
      });
      server = started;
      await new Promise<void>((resolve) => started.listen(0, "127.0.0.1", resolve));
      const { port } = started.address() as AddressInfo;
      return `http://127.0.0.1:${String(port)}`;
    }

    it("rejects a fetch to a non-loopback host because net connect is disabled", async () => {
      const error: unknown = await fetch("https://api.anthropic.com/v1/messages").then(
        () => undefined,
        (rejection: unknown) => rejection,
      );

      expect(error).toBeInstanceOf(TypeError);
      const cause = (error as TypeError).cause as { code?: unknown; message?: unknown };
      expect(cause.code).toBe("UND_MOCK_ERR_MOCK_NOT_MATCHED");
      expect(String(cause.message)).toMatch(/api\.anthropic\.com/);
    });

    it("lets a fetch to a loopback server started in the test through", async () => {
      const origin = await startLoopbackServer("hola");

      const res = await fetch(`${origin}/ping`);

      expect(res.status).toBe(200);
      expect(await res.text()).toBe("hola");
    });

    it("keeps web streams for reading a loopback response body", async () => {
      const origin = await startLoopbackServer("uno dos");

      const res = await fetch(origin);
      if (res.body === null) throw new Error("expected a response body");
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let text = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        text += value;
      }

      expect(res.body).toBeInstanceOf(ReadableStream);
      expect(text).toBe("uno dos");
    });

    it("passes an AbortController signal through to fetch", async () => {
      const origin = await startLoopbackServer("abortable");
      const controller = new AbortController();

      const res = await fetch(origin, { signal: controller.signal });

      expect(await res.text()).toBe("abortable");
    });

    it("unsets ANTHROPIC_API_KEY", () => {
      expect(process.env.ANTHROPIC_API_KEY).toBeUndefined();
    });

    it("unsets GROQ_API_KEY", () => {
      expect(process.env.GROQ_API_KEY).toBeUndefined();
    });
  });
}
