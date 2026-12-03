// Loaded by every Vitest project (ADR 0006): tests never touch the network or
// the real Claude or Groq APIs. Evals never load this file.
import { MockAgent, setGlobalDispatcher } from "undici";

delete process.env.ANTHROPIC_API_KEY;
delete process.env.GROQ_API_KEY;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** `host` includes the port, e.g. `127.0.0.1:54321` or `[::1]:54321`. */
function isLoopback(host: string): boolean {
  const hostname = host.replace(/:\d+$/, "");
  return LOOPBACK_HOSTS.has(hostname);
}

const agent = new MockAgent();
agent.disableNetConnect();
agent.enableNetConnect(isLoopback);
setGlobalDispatcher(agent);
