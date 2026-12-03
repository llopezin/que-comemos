// Reads a whole SSE body into `{ event, data }` pairs, for route tests.
export interface SseEvent {
  event: string;
  data: unknown;
}

export function readSseEvents(body: string): SseEvent[] {
  return body
    .split(/\r?\n\r?\n/)
    .filter((frame) => frame.trim() !== "")
    .map((frame) => {
      let event = "message";
      const data: string[] = [];
      for (const line of frame.split(/\r?\n/)) {
        if (line.startsWith("event:")) event = line.slice("event:".length).trim();
        if (line.startsWith("data:")) data.push(line.slice("data:".length).trimStart());
      }
      return { event, data: JSON.parse(data.join("\n")) as unknown };
    });
}
