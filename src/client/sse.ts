// Reads a POST SSE body (ADR 0002): EventSource can't POST, so the frames are
// parsed here as they arrive.

export interface SseFrame {
  event: string;
  data: string;
}

/** Yields each frame as soon as its blank line arrives. */
export async function* readSseFrames(body: ReadableStream<Uint8Array>): AsyncGenerator<SseFrame> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      buffer = buffer.replace(/\r\n?/g, "\n");
      let end = buffer.indexOf("\n\n");
      while (end !== -1) {
        const frame = parseFrame(buffer.slice(0, end));
        buffer = buffer.slice(end + 2);
        if (frame !== undefined) yield frame;
        end = buffer.indexOf("\n\n");
      }
      if (done) return;
    }
  } finally {
    // Stops the download when the caller stops reading early.
    void reader.cancel().catch(() => undefined);
  }
}

function parseFrame(text: string): SseFrame | undefined {
  let event = "message";
  const data: string[] = [];
  for (const line of text.split("\n")) {
    const colon = line.indexOf(":");
    if (colon === 0) continue; // a comment
    const field = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (field === "event") event = value;
    if (field === "data") data.push(value);
  }
  return data.length === 0 ? undefined : { event, data: data.join("\n") };
}
