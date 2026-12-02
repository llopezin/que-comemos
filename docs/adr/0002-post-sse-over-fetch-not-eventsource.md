# Stream with POST + fetch-read SSE, not EventSource

Streaming endpoints (Recipe Card generation, the Adaptation chat) are `POST` requests that respond with `text/event-stream`. The browser reads them with `fetch` and a `ReadableStream` parser and cancels them with an `AbortController`, and there is no automatic reconnect. Cancelling is then one chain: client abort → connection close → server abort signal → the SDK request's `signal`.

## Considered Options

- **`EventSource`:** the browser's built-in SSE client. We rejected it for two reasons. It only supports GET, so the Ingredient List and Allergy Profile (health data) would go in the URL, where they end up in logs and history. It also reconnects on its own, which would silently start a new, billed Claude call after a dropped stream.
