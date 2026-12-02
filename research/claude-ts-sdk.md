# Claude API capabilities in the TypeScript SDK

Research for issue #3 (map #1). It answers what the official Anthropic TypeScript SDK (`@anthropic-ai/sdk`) offers for each requirement in the brief, and how the **AI Client** should use it.

- **Researched:** 2026-12-02.
- **SDK version:** `@anthropic-ai/sdk` **1.16.0**, read at commit [`a99a944`](https://github.com/anthropics/anthropic-sdk-typescript/tree/a99a9446e88658e2e5524e6719875ee1498412c1). All SDK line links below are pinned to that commit.
- **Docs:** platform.claude.com pages as served on the same date. The `claude-api` skill (cached 2026-11-03) was checked against them.
- **Version-dependent items** are marked **[version]**. Items with **no primary source** are marked **[unverified]**.

## Summary

| Need | Use | Why |
|---|---|---|
| Recipe Card(s) from an Ingredient List | **Structured outputs**: `output_config.format` with `zodOutputFormat(RecipeCardSchema)` via `client.messages.parse()` or `.stream()` | Constrained decoding returns the schema directly. Forced tool use is **rejected (400)** on Claude Opus 5.5 and Sonnet 5.5. |
| Adaptation chat | `client.messages.stream()` with one client tool `update_recipe` (`strict: true`, `tool_choice: auto`) | Text streams to the user, and the full new Recipe Card arrives as a `tool_use` block. |
| Cancel | `signal: AbortSignal` request option, or `stream.abort()` | Throws `APIUserAbortError`. Billing after the abort: **[unverified]**. |
| Timeouts/retries | `timeout` (ms) and `maxRetries` on the client or per request | Defaults: 10 min, and 2 retries on connection errors, timeouts, 408, 409, 429 and 5xx. `retry-after` is honoured. `maxRetries: 0` disables retries. |
| Cache the system prompt | `cache_control: {type: "ephemeral"}` on the last system block | Prefix must be at least 512 tokens on current models. Check `usage.cache_read_input_tokens`. |
| Usage and stop reason | `await stream.finalMessage()` returns `.usage` and `.stop_reason` | Or read `message_start` and `message_delta` events. Deltas are cumulative. |

---

## 1. Structured output vs. tool use for a Recipe Card

The API has two separate mechanisms ([Structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs), "Using both features together"):

- **JSON outputs (`output_config.format`).** These constrain *what Claude says*: the response text is JSON matching the schema.
- **Strict tool use (`strict: true` on a tool).** This constrains *how Claude calls your functions*: the `tool_use.input` matches the tool's `input_schema`.

Both can be used in the same request.

**For generating Recipe Cards from an Ingredient List**, use JSON outputs. The TS SDK helper is `zodOutputFormat` from `@anthropic-ai/sdk/helpers/zod`. It works with `client.messages.parse()` and `client.messages.stream()`, and `finalMessage()` on a stream returns a `ParsedMessage` with `parsed_output` ([MessageStream.ts L395](https://github.com/anthropics/anthropic-sdk-typescript/blob/a99a9446e88658e2e5524e6719875ee1498412c1/src/lib/MessageStream.ts#L395), [L561](https://github.com/anthropics/anthropic-sdk-typescript/blob/a99a9446e88658e2e5524e6719875ee1498412c1/src/lib/MessageStream.ts#L561)). `zod` is an optional peer dependency (`^3.25.0 || ^4.0.0`, package.json at the pinned commit).

```ts
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";

const RecipeCard = z.object({
  name: z.string(),
  estimatedMinutes: z.number().int(),
  servings: z.number().int(),
  ingredients: z.array(z.object({ name: z.string(), quantity: z.string() })),
  steps: z.array(z.string()),
  allergens: z.array(z.string()),
});
const Proposal = z.object({ recipes: z.array(RecipeCard) });

const res = await client.messages.parse({
  model: "claude-opus-5-5",
  max_tokens: 16000,
  system: [{ type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
  messages: [{ role: "user", content: ingredientListAsData }],
  output_config: { format: zodOutputFormat(Proposal), effort: "low" },
});
if (res.stop_reason !== "end_turn" || !res.parsed_output) { /* refusal / max_tokens: see below */ }
```

### Why not forced tool use

On **Claude Opus 5.5** (the skill's default model) `tool_choice: {type: "any"}` and `{type: "tool", name}` are **rejected with a 400**. Only `auto` and `none` are accepted ([Opus 5.5 migration guide](https://platform.claude.com/docs/en/models/opus-5-5/migration-guide), "Tool choice"). The skill says the same applies to Sonnet 5.5 and Fable 5.1/5.2 **[version]**. The old "force a tool call to get JSON" pattern therefore does not port to the current models, and `output_config.format` is the documented replacement.

### Caveats the AI Client must handle

These come from [Structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs), "Invalid outputs" and "Schema complexity limits".

- **Refusal and truncation.** With `stop_reason: "refusal"` (HTTP 200, still billed) or `"max_tokens"`, the output may not match the schema, and `parsed_output` can be `null`. Check `stop_reason` before trusting the output.
- **Enum casing is not guaranteed.** Values may differ from the schema in capitalisation. If allergens become an enum, the **Allergen Check** must compare case-insensitively. It is code-side anyway, per the glossary.
- **Constraints are stripped before sending.**
  - What is stripped: unsupported constraints such as `minimum`, `maximum`, `minLength` and `maxLength`.
  - What still checks them: the SDK helper validates the response against the original Zod schema, so a value can pass the API and still fail the helper ("How SDK transformation works").
  - Not supported at all: recursive schemas.
  - Required: every object needs `additionalProperties: false`. The helper adds it.
- **Complexity limits per request.** They are summed over all strict schemas and the format schema together: 20 strict tools, **24 optional parameters**, and **16 union-typed parameters**. Beyond those there is a 400 "Schema is too complex for compilation". Keep the Recipe Card schema mostly `required`.
- **First-use latency.** The grammar compiles on first use and is cached for 24 h. Changing the schema, or the tool set when tools are also used, invalidates that cache. The injected format instructions also cost input tokens, and changing `output_config.format` invalidates the prompt cache.

## 2. Streaming chat while the model may call `update_recipe`

Use `client.messages.stream()` with `update_recipe` defined as a strict client tool whose input schema is the full Recipe Card. Text deltas go to the chat UI. When the turn ends with `stop_reason: "tool_use"`, the `tool_use` block's `input` is the new Recipe Card, and it replaces the previous one (glossary: **Adaptation**).

```ts
const stream = client.messages.stream(
  {
    model: "claude-opus-5-5",
    max_tokens: 16000,
    system: [{ type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
    tools: [{
      name: "update_recipe",
      description: "Replace the current Recipe Card with this complete, adapted Recipe Card.",
      strict: true,
      input_schema: RECIPE_CARD_JSON_SCHEMA, // additionalProperties:false, all fields required
    }],
    tool_choice: { type: "auto" },            // any/tool are 400 on Opus 5.5
    messages,
  },
  { signal },                                  // see §3
);

stream.on("text", (delta) => sendToBrowser({ type: "text", delta }));
stream.on("inputJson", (_partial, snapshot) => sendToBrowser({ type: "card-preview", snapshot })); // optional

const msg = await stream.finalMessage();
if (msg.stop_reason === "refusal" || msg.stop_reason === "max_tokens") { /* do not apply a card */ }
const call = msg.content.find((b): b is Anthropic.ToolUseBlock => b.type === "tool_use" && b.name === "update_recipe");
if (call) {
  const card = RecipeCard.parse(call.input);   // always validate; then run the Allergen Check
}
```

Points that shape the design:

- **`auto` does not guarantee a call.** When the user asks for an Adaptation, the system prompt must tell the model to call `update_recipe`, and the code must check whether a `tool_use` block arrived. Retry or tell the user if it did not. This point comes from the `claude-api` skill. The [Opus 5.5 migration guide](https://platform.claude.com/docs/en/models/opus-5-5/migration-guide) only says forced choice is rejected.
- **Every `tool_use` must be answered by a `tool_result`** in the very next user message, with the `tool_result` blocks *first* in that message's content ([Handle tool calls](https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls)). There are two options, and this is a **design decision for the spec**:
  - **(a)** Send `{type:"tool_result", tool_use_id, content:"applied"}` immediately in a second call, so the model can write a short confirmation. This adds latency and tokens.
  - **(b)** Hold it and put it first in the user's next chat message.
  - If the Allergen Check rejects the card, return `is_error: true` with the reason, so the model can try again.
- **`eager_input_streaming: true`** on the tool streams the card's JSON as it is generated, without the server buffering and validating each parameter ([Fine-grained tool streaming](https://platform.claude.com/docs/en/agents-and-tools/tool-use/fine-grained-tool-streaming)).
  - The skill recommends it by default for streamed client tools.
  - The cost: the server no longer validates the input, and the SDK's tolerant parser can return a truncated object. If the stream cannot be parsed at all, `finalMessage()` rejects with a non-`APIError`; catch that and re-issue the request.
  - **[unverified]** How eager streaming interacts with `strict: true` is not documented.
  - A Recipe Card is small (around 1K tokens), so the latency gain is modest. **Validate with Zod whether or not it is on.**
- **The `inputJson` event** gives `(partialJson, jsonSnapshot)` ([MessageStream.ts L34](https://github.com/anthropics/anthropic-sdk-typescript/blob/a99a9446e88658e2e5524e6719875ee1498412c1/src/lib/MessageStream.ts#L34)). Use it if the UI should build the card progressively.
- **Thinking runs on every Opus 5.5 request.**
  - It cannot be disabled, and the default effort is `medium` ([Opus 5.5 migration guide](https://platform.claude.com/docs/en/models/opus-5-5/migration-guide)).
  - `thinking.display` defaults to `"omitted"`, so the user sees a pause before the first text delta, and thinking tokens are billed as output.
  - Set `output_config.effort` explicitly. `low` is the skill's suggestion for chat; the evals should decide.
- **Sampling parameters are not accepted.** `temperature`, `top_p` and `top_k` must be omitted on Opus 5.5, which is the same migration guide. Eval Cases cannot pin temperature.
- **Errors mid-stream are not retried.** After the 200, an API error arrives as an SSE `error` event. The SDK throws it as `APIError` (with no useful status) and **does not retry** ([Handle errors](https://platform.claude.com/docs/en/api/handle-errors#handle-an-error-in-a-stream)). Branch on `err.type`, for example `"overloaded_error"`.
- **The conversation must be append-only (preserved thinking on Opus 5.5).** Thinking blocks are tied to the model and the conversation. If code edits the `system` prompt, `tools`, or earlier messages mid-conversation, those blocks fail a prefix check, which "might or might not result in a 400" ([Opus 5.5 migration guide](https://platform.claude.com/docs/en/models/opus-5-5/migration-guide), "Thinking blocks are tied to the model and the conversation"; [Prefix checks](https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks)). For the AI Client this means:
  - Persist each assistant turn's full `content`, including thinking blocks with their signatures and any `tool_use`, and replay it unchanged.
  - Never rewrite an earlier turn to swap in the current Recipe Card. The latest card lives in our state, not in an edited history.
  - Keep `system` and `tools` fixed for the life of a conversation. If the Allergy Profile changes mid-chat, append it as a new message; Opus 5.5 accepts a mid-conversation `role: "system"` message for this.
  - Eval Cases with an Adaptation step should not splice in hand-written assistant turns that contain thinking blocks.
  - **[version]** The skill says enforcement depends on account creation date (accounts created on or after 2026-08-31). Assume it is enforced.
- **[version]** The tool runner (`client.beta.messages.toolRunner` + `betaZodTool`) is beta. Because `update_recipe` is a single-call "apply" tool with no loop, a plain `messages.stream()` is the simpler fit.

## 3. Cancelling an in-flight request

There are two ways to cancel ([TypeScript SDK docs](https://platform.claude.com/docs/en/cli-sdks-libraries/sdks/typescript), "Handling errors" and "Streaming responses"):

- **Pass `signal`** (an `AbortSignal`) in the request options. `MessageStream` wires it to its internal controller ([MessageStream.ts L227-L231](https://github.com/anthropics/anthropic-sdk-typescript/blob/a99a9446e88658e2e5524e6719875ee1498412c1/src/lib/MessageStream.ts#L227-L231)).
- **Call `stream.abort()`** ([L297-L299](https://github.com/anthropics/anthropic-sdk-typescript/blob/a99a9446e88658e2e5524e6719875ee1498412c1/src/lib/MessageStream.ts#L297-L299)).

With a raw `create({stream: true})` iterator, use `break` or `stream.controller.abort()`.

What the caller sees: the awaited promise or iterator rejects with **`Anthropic.APIUserAbortError`**, and the `abort` event fires. Per the SDK docs, an `instanceof APIError` check *does* match `APIUserAbortError`, because it extends `APIError` ([core/error.ts L132](https://github.com/anthropics/anthropic-sdk-typescript/blob/a99a9446e88658e2e5524e6719875ee1498412c1/src/core/error.ts#L132)). Test for it **before** any `APIError` branch, so a user's stop is not logged or retried as an API failure. Retry backoff sleeps also honour the signal ([client.ts L2056](https://github.com/anthropics/anthropic-sdk-typescript/blob/a99a9446e88658e2e5524e6719875ee1498412c1/src/client.ts#L2056)).

```ts
// server route: tie the SDK request to the browser connection
const ac = new AbortController();
req.on("close", () => ac.abort());          // or the framework's request.signal
const stream = client.messages.stream(params, { signal: ac.signal });
try { await stream.finalMessage(); }
catch (e) { if (e instanceof Anthropic.APIUserAbortError) return; throw e; }
```

**[unverified] Does aborting stop billing?** The SDK closes the HTTP connection. No Anthropic page I found says that closing the connection stops generation, or how the cut-off tokens are billed:

- Searched: streaming, errors, handle-errors, the create-message reference and the TS SDK page.
- Found: community reports from third-party gateways disagree, so they are not evidence.

What this means in practice:

- Tokens generated up to the abort should be assumed billed.
- `finalMessage()` rejects on abort, so the usage for an aborted turn has to come from the last `message_start` / `message_delta` event seen (§6). The output count may be undercounted.
- **To settle it:** run a spike that aborts at a known point and compares the Usage & Cost API with the last streamed `usage`. Until then, `DECISIONS.md` should state this as an assumption.

**Consequence for the stack.** The SDK refuses to run in a browser unless `dangerouslyAllowBrowser: true` is set, because that exposes the API key ([TS SDK docs](https://platform.claude.com/docs/en/cli-sdks-libraries/sdks/typescript), "Requirements"). The AI Client therefore runs **server-side**. A browser "stop" only reaches Anthropic if the server turns the client disconnect (or an explicit cancel call) into the SDK `signal`.

## 4. Timeouts and retries

Verified in source at the pinned commit and in the [TS SDK docs](https://platform.claude.com/docs/en/cli-sdks-libraries/sdks/typescript) ("Retries", "Timeouts", "Long requests").

| Setting | Default | Source |
|---|---|---|
| `timeout` (milliseconds) | 10 min | [client.ts L1107](https://github.com/anthropics/anthropic-sdk-typescript/blob/a99a9446e88658e2e5524e6719875ee1498412c1/src/client.ts#L1107) |
| `maxRetries` | 2 (3 attempts) | [client.ts L1122](https://github.com/anthropics/anthropic-sdk-typescript/blob/a99a9446e88658e2e5524e6719875ee1498412c1/src/client.ts#L1122) |

Both can be set on the client or per request: `client.messages.create(params, { timeout, maxRetries, signal })`.

**What is retried** ([`shouldRetry`, L1980-L2018](https://github.com/anthropics/anthropic-sdk-typescript/blob/a99a9446e88658e2e5524e6719875ee1498412c1/src/client.ts#L1980-L2018), plus the connection-error path at L1703-L1746):

- Connection errors, and the SDK's own timeouts (`APIConnectionTimeoutError`).
- If the response has `x-should-retry: true` or `false`, that header **wins** over the status.
- Otherwise these statuses: **408, 409, 429, and anything 500 or above**. That includes 529 overloaded.
- Not retried: other 4xx (400, 401, 403, 404, 413). Errors that arrive inside a stream after the 200 are also not retried (§2).
- One special case: a single 401 is retried after an OAuth token refresh. It does not apply to API-key auth.

**Delay between attempts** ([`retryRequest`, L2020-L2059](https://github.com/anthropics/anthropic-sdk-typescript/blob/a99a9446e88658e2e5524e6719875ee1498412c1/src/client.ts#L2020-L2059); [backoff, L2061-L2074](https://github.com/anthropics/anthropic-sdk-typescript/blob/a99a9446e88658e2e5524e6719875ee1498412c1/src/client.ts#L2061-L2074)):

1. `retry-after-ms` is read first.
2. Then `retry-after`, as seconds or an HTTP date.
3. Any positive value up to about 24.8 days (2³¹−1 ms) is obeyed as-is. **There is no SDK cap**, so a long `retry-after` on a 429 will hold the request open.
4. Otherwise the SDK uses exponential backoff: 0.5 s × 2ⁿ, capped at 8 s, with up to 25% jitter.

**What the timeout covers.** The timer is armed around `fetch` only and cleared once the response headers arrive ([L1905-L1916](https://github.com/anthropics/anthropic-sdk-typescript/blob/a99a9446e88658e2e5524e6719875ee1498412c1/src/client.ts#L1905-L1916)). For a stream, `timeout` therefore covers time to the first byte, not the whole generation. A **stall timeout** during the stream has to be ours: a timer reset on every event, which calls `abort()` when it fires.

Timed-out requests are retried, so the worst case is about `timeout × (maxRetries+1)` plus the backoff delays.

**Long non-streaming requests [version].** The SDK throws an `AnthropicError` before sending a non-streaming request whose `max_tokens` implies more than 10 minutes (roughly `max_tokens` > 21,333), unless `timeout` is set explicitly ([L1509-L1519](https://github.com/anthropics/anthropic-sdk-typescript/blob/a99a9446e88658e2e5524e6719875ee1498412c1/src/client.ts#L1509-L1519); docs "Long requests"). Streaming avoids this.

**If we own retries:** set `maxRetries: 0` on the client, then read `err.status`, `err.headers?.get("retry-after")` and `err.type` from `Anthropic.APIError` subclasses. Catch them in this order: `APIUserAbortError` → `RateLimitError` → `APIConnectionTimeoutError` / `APIConnectionError` → `APIError`. In TS, `APIConnectionError` is a subclass of `APIError`, so check it first.

```ts
const client = new Anthropic({ timeout: 30_000, maxRetries: 0 }); // we own retries + stall timer
```

## 5. Prompt caching for the system prompt

Sources: [Prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) and the TS skill README.

- **Marking the cache point.** Put `cache_control: { type: "ephemeral" }` on the last `system` text block (shown in §1 and §2). The default TTL is 5 min; `ttl: "1h"` is optional. Alternatively, a top-level `cache_control` on the request caches the last cacheable block automatically. The limit is 4 breakpoints per request.
- **Render order and what stays out.**
  - The order is `tools` → `system` → `messages`, so a breakpoint on the last system block caches the tools and the system prompt together.
  - The tool list must be identical and deterministic on every request. Ingredient List, Allergy Profile and timestamps must **not** go into `system`; put them in `messages`, after the breakpoint.
  - A per-turn operator note can go in a mid-conversation `{role:"system"}` message. On Opus 5.5 that keeps the cached prefix.
- **Minimum size.** The minimum cacheable prefix is **512 tokens** on Opus 5.5, Sonnet 5.5 and Haiku 5.5 ([Prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching), "minimum cacheable prompt length"). Shorter prefixes silently don't cache.
  - **[version]** The minimum is 1024–4096 on older models.
- **Prices.**
  - Cache writes cost 1.25× the input price (5 min TTL) or 2× (1 h TTL).
  - Cache reads on Opus 5.5 cost **$0.20/MTok (0.05×)**; on Sonnet 5.5, $0.10/MTok.
- **What invalidates the cache.** Caches are per model. Changing `output_config.format` also invalidates them.
- **Verifying hits.** Check `usage.cache_read_input_tokens > 0` on the second identical-prefix request; `cache_creation_input_tokens` shows the writes. The skill recommends this as a standing integration-test assertion.

## 6. Usage and stop reason from a streamed response

Sources: the [Streaming docs](https://platform.claude.com/docs/en/build-with-claude/streaming), "Event types", and the TS skill streaming guide.

- **Simplest:** `const msg = await stream.finalMessage()`. It gives `msg.usage` (`input_tokens`, `output_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens`) and `msg.stop_reason`. Thinking tokens are included in `output_tokens`.
- **Event by event:**
  - `message_start.message.usage` carries the input and cache counts.
  - Each `message_delta` carries `delta.stop_reason` and `usage.output_tokens`. These are **cumulative**, so take the last value; don't sum them.
- **Aborted streams:** `finalMessage()` rejects. Track the latest `message_delta` usage as events arrive if aborted turns must be costed (§3).
- **Stop reasons to handle:**

| Stop reason | What to do |
|---|---|
| `end_turn` | Normal end. |
| `tool_use` | `update_recipe` was called. |
| `max_tokens` | Truncated; never apply a partial card. |
| `refusal` | Check `stop_details.category` and do not apply. |
| `pause_turn` | Server tools only. Not expected here. |
| `stop_sequence` | Not used. |

```ts
let usage: Anthropic.Usage | undefined; let stopReason: string | null = null;
for await (const ev of stream) {
  if (ev.type === "message_start") usage = ev.message.usage;
  if (ev.type === "message_delta") { stopReason = ev.delta.stop_reason; usage = { ...usage!, output_tokens: ev.usage.output_tokens }; }
}
```

## Other findings that touch other tickets

- **Model choice.**
  - The skill's default is `claude-opus-5-5` ($4/$20 per MTok, effort default `medium`, thinking always on).
  - `claude-sonnet-5-5` costs $2/$10, and `claude-haiku-5-5` costs $0.10/$0.50 for prompts up to 100K tokens.
  - All three support structured outputs and 512-token caching. Forced `tool_choice` is rejected on Opus 5.5 and Sonnet 5.5.
  - This is for the model and evals ticket to decide; the AI Client should take the model as config.
- **Refusal fallbacks [version].** The skill recommends opting into server-side `fallbacks` on Opus 5.5: the beta `server-side-fallback-2026-07-01` with `fallbacks: "default"`, on `client.beta.messages`. It is relevant if refusals show up in evals; not needed to start.
- **Test double.** The primary seam is the AI Client interface (glossary). For tests of the adapter itself, the SDK accepts `fetch` (a custom fetch function) and `baseURL` client options ([client.ts L842-L865](https://github.com/anthropics/anthropic-sdk-typescript/blob/a99a9446e88658e2e5524e6719875ee1498412c1/src/client.ts#L842-L865)). Canned SSE can be fed to the real `MessageStream` with no network.
- **Prompt injection.** Ingredient lists and chat text are user content, so keep them in `messages`, never in `system`. Validate every `update_recipe` input against Zod and the Allergen Check before applying it.

## Sources

- **Anthropic TypeScript SDK**, commit [`a99a944`](https://github.com/anthropics/anthropic-sdk-typescript/tree/a99a9446e88658e2e5524e6719875ee1498412c1) (v1.16.0): `src/client.ts`, `src/lib/MessageStream.ts`, `package.json`.
- **TypeScript SDK docs:** https://platform.claude.com/docs/en/cli-sdks-libraries/sdks/typescript
- **Structured outputs:** https://platform.claude.com/docs/en/build-with-claude/structured-outputs
- **Streaming messages:** https://platform.claude.com/docs/en/build-with-claude/streaming
- **Fine-grained tool streaming:** https://platform.claude.com/docs/en/agents-and-tools/tool-use/fine-grained-tool-streaming
- **Handle errors:** https://platform.claude.com/docs/en/api/handle-errors
- **Errors:** https://platform.claude.com/docs/en/api/errors
- **Prompt caching:** https://platform.claude.com/docs/en/build-with-claude/prompt-caching
- **Claude Opus 5.5 migration guide:** https://platform.claude.com/docs/en/models/opus-5-5/migration-guide
- **Handle tool calls:** https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls
- **Prefix checks on thinking blocks:** https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks
- **`claude-api` skill** (bundled 2.1.334, model table cached 2026-11-03). Used for orientation, with each claim checked against the pages above. Skill-only claims are marked **[version]**.
