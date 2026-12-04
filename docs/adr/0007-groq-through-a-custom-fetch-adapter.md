# Groq through a custom fetch adapter on the AI Client's own loop, not a multi-provider SDK

There is no Anthropic API key yet, but there is a Groq key. Groq becomes a second **model provider** behind the AI Client, **alongside** Claude, not instead of it. Claude stays the default, and the brief's Claude integration and Claude Eval Run still need an Anthropic key.

The retry loop, timers, abort handling, spans, GenAI metrics and cost estimate from ADR 0006 move out of the Anthropic adapter into one provider-agnostic call loop (`src/server/ai/call-loop.ts`). Each provider plugs in a single **attempt**: one HTTP call that yields normalised events and returns, or throws, a normalised result. Anthropic's attempt span stays `claude.attempt`. Groq's is `groq.attempt`, and `gen_ai.provider.name` says which provider answered. The Groq adapter (`src/server/ai/groq-client.ts`) is a small `fetch` client with no SDK. Recipes are one non-streamed call with a strict `json_schema`, and the Adaptation Chat is one streamed call with the `update_recipe` tool.

A route's provider follows from its model id. Each `MODEL_CATALOG` entry carries its provider and its prices, so there is no separate provider setting to keep in step. `createAiClientFactory(config, { anthropic, groq })` is a router: it builds at most one client per provider, lazily, dispatches each route to its model's provider, and names the missing key variable. Each provider's key variable and Config field sit in one table, `PROVIDERS` (in `src/server/ai-client-factory.ts`). Its real adapter sits in another, `ADAPTERS` (in `src/server/ai/adapters.ts`), which both entry points build from. The evals pick their judge the same way, through the `JUDGES` registry behind `createJudgeFor` in `evals/judge/judges.ts`. Baseline judge flags are only compared between runs scored by the same judge model.

## Considered Options

- **The Vercel AI SDK.** Rejected for four reasons:
  - it brings its own retries and telemetry, which would duplicate or fight the AI Client's loop and spans;
  - it hides the request shape that the adapter tests check;
  - the fake-`fetch` seam from ADR 0006 fits a `fetch` adapter directly;
  - it would be one more dependency.
- **The OpenAI SDK pointed at Groq's OpenAI-compatible endpoint.** Rejected for the same reasons. It also fits Groq's extensions (`x_groq.usage`, `x_groq.error`, `reasoning`) only loosely.
- **The Groq SDK.** Rejected for the same reasons. It would also mean a second SDK with retries to switch off.

## Consequences

- **Recipes on Groq are not streamed.** Groq doesn't support streaming with structured outputs. The recipes route isn't live anyway, so one whole-response timeout (`ai.retry.nonStreamTimeoutMs`) replaces the first-byte and stall timers there.
- **An aborted Groq call is charged an estimate.** Groq reports usage only at the end of a response, so an attempt that ends without usage is estimated at characters ÷ 4, rounded up: the request's messages for input, and the text, tool arguments and reasoning received for output. The Usage Limit, cost and metrics use the estimate, and `quecomemos.usage.estimated` marks it on the attempt and chat spans. Reported usage always wins. There is no estimate for a Groq error status (Groq doesn't bill server errors) or for a connection error before the response headers. A streamed Groq attempt that fails before usage arrives (an abort, a stall, a cut, or an `x_groq.error`) is charged its estimate.
- **Effort above `high` is sent as `high`.** Groq's `reasoning_effort` stops at `high`, so a `reasoning_effort` above it (`xhigh`, `max`) is sent as `high`.
- **The Groq judge waits out a long `retry-after`.** It clamps a `retry-after` above 60 s to 60 s and waits, where the AI Client gives up above its cap (ADR 0006). The judge sits outside the AI Client, and an Eval Run would rather wait than lose a score. The cap is the judge's own: the Anthropic SDK that the Opus judge uses waits out any `retry-after`. Its other numbers follow that SDK: the statuses it retries, plus Groq's 498 (capacity exceeded), and a backoff from 500 ms that doubles per retry.
- **Unverified Groq behaviours**, to confirm in the first real Eval Run:
  - that the request id comes back in an `x-request-id` header;
  - that an invalid tool call is a 400 with `tool_use_failed`, which becomes `rejected_request` with no correction retry;
  - that SSE keepalive comments, if Groq sends them, don't reset the stall timer;
  - whether numeric enums work in strict mode (the Groq judge avoids them and sends the score as an integer);
  - whether a cancelled stream is billed.
- Prompts have no provider variants. Whether they work well on gpt-oss is a question for an Eval Run.
- A third provider still has to touch:
  - its adapter and attempt;
  - its name in `ModelProvider`, and its `MODEL_CATALOG` entries;
  - its row in `PROVIDERS`, and its key field in `Config`;
  - its key in the logger's redact paths (ADR 0003) and in `test/setup/offline.ts` (ADR 0006), kept explicit because their tests name each key, and in `.env.example`;
  - its entry in `ADAPTERS`;
  - its entry in `JUDGES`, with its judge's `fetch` in `JudgesDeps`, if it judges;
  - the tests' fake builders, which list every provider.
