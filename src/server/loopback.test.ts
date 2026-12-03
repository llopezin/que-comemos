// Row 2, latency, over a real socket: the app served by @hono/node-server on
// 127.0.0.1, where a real `fetch` abort (a socket close) must reach the AI
// Client's signal. The in-process tests can't see this: only node-server turns
// a closed connection into an aborted request signal.
import type { AddressInfo } from "node:net";
import { serve, type ServerType } from "@hono/node-server";
import { afterEach, describe, expect, it } from "vitest";
import { createFakeAiClient } from "../../test/support/fake-ai-client";
import { hangs } from "../../test/support/scenarios";
import { testDeps } from "../../test/support/server-deps";
import { createApp } from "./app";

let server: ServerType | undefined;

afterEach(async () => {
  const closing = server;
  server = undefined;
  if (closing === undefined) return;
  // Drop the keep-alive connection rather than wait for it to time out.
  if ("closeAllConnections" in closing) closing.closeAllConnections();
  await new Promise<void>((resolve) => {
    closing.close(() => {
      resolve();
    });
  });
});

function listen(app: ReturnType<typeof createApp>): Promise<string> {
  return new Promise((resolve) => {
    server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, (info: AddressInfo) => {
      resolve(`http://127.0.0.1:${String(info.port)}`);
    });
  });
}

describe("loopback: a real fetch abort (row 2)", () => {
  it("reaches the AI Client's signal when the client closes the socket", async () => {
    const ai = createFakeAiClient(hangs.scripts);
    const origin = await listen(createApp(testDeps({ aiClientFactory: () => ai })));
    const controller = new AbortController();

    const res = await fetch(`${origin}/api/proposals`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ingredients: hangs.ingredients, allergies: hangs.allergies }),
      signal: controller.signal,
    });
    expect(res.status).toBe(200);
    await expect.poll(() => ai.calls.length).toBe(1);
    const call = ai.calls[0];
    if (call === undefined) throw new Error("the AI Client was not called");
    expect(call.signal.aborted).toBe(false);

    controller.abort();

    await expect.poll(() => call.signal.aborted).toBe(true);
  });
});
