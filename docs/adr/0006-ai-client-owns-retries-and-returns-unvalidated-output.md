# The AI Client owns retries and returns unvalidated output; tests use two seams

The Anthropic SDK runs with `maxRetries: 0`. The AI Client runs its own retry loop instead, which:

- retries only 429, 529 (overload), 5xx and connection errors, and only before the first event reaches the caller;
- uses capped exponential backoff with jitter;
- honours `retry-after` up to a cap, and gives up immediately above it;
- runs its own time-to-first-byte timeout and stall timer, and retries neither;
- opens one span per attempt.

The AI Client takes domain inputs (Ingredient List, Allergy Profile, current card, chat window, request). It returns the model's structured output or `update_recipe` input as `unknown`, along with the stop reason and usage. Every error carries the usage so far, aborts included.

Zod validation, the correction retry, the Allergen Check and regeneration live one layer up, in the server's use-case functions. Those functions take the AI Client as a dependency and expose the raw output alongside what is shown. Evals call them in-process.

Tests therefore have two seams below HTTP:

- **Adapter seam:** the real AI Client, fed canned HTTP and SSE through the SDK's `fetch` option. It tests the retry policy, error mapping, the stall timer and the attempt spans.
- **AI Client seam:** a scripted fake AI Client. It drives the use cases, the routes (`app.request` on `createApp(deps)`) and the UI, which runs in jsdom against the in-process app. Every situation in the brief's test table is reproduced at this seam.

## Considered Options

- **Keep the SDK's retries.** Rejected. Attempts are invisible, so there is no span per attempt. `retry-after` is honoured with no cap. The SDK's `timeout` stops at response headers. And a fake AI Client would bypass the retry code entirely, leaving "what is retried and what is not" untested.
- **Retries above the AI Client, in a service.** This would make the fake AI Client enough to test retries. Rejected because only the adapter knows HTTP status, `retry-after` and whether a stream has started. A service would need all three leaked through the interface.
- **The AI Client returns parsed, validated cards.** Rejected. The double could not push "schema-invalid JSON" through the real validation, and evals could not see the raw output from before the Allergen Check.
- **`vi.mock` of the AI Client module, MSW, or Playwright.** Rejected in favour of dependency injection and a full in-process stack. The one path the in-process stack can't reach, a real socket close becoming the server's abort, gets a single loopback test.

## Consequences

- Retry numbers (attempts, caps, timeouts) live in config. The time-to-first-byte timeout must sit well above 20 s, so the brief's "latency > 20 s" shows a loading state, not an error.
- A stream that is cut after text has reached the person is never retried by the server. The person sees partial text marked incomplete and can retry.
- Tests never construct the real adapter without a fake `fetch`. A Vitest setup unsets the API key and blocks every non-loopback connection, and CI runs the tests with no network namespace.
