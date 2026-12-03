import { describe, expect, it } from "vitest";
import { chatWindowSchema } from "../shared/chat-window";
import { buildChatWindow, type ChatMessage } from "./chat-messages";

const person = (text: string): ChatMessage => ({ role: "person", text });
const reply = (text: string, status: "complete" | "stopped" | "cut" = "complete"): ChatMessage => ({
  role: "assistant",
  text,
  status,
});

describe("buildChatWindow", () => {
  it("sends person and assistant entries in order", () => {
    expect(buildChatWindow([person("para 6 personas"), reply("Hecho, para 6.")])).toEqual([
      { role: "person", text: "para 6 personas" },
      { role: "assistant", text: "Hecho, para 6." },
    ]);
  });

  it("keeps only the last 6 entries", () => {
    const messages = Array.from({ length: 5 }, (_, i) => [
      person(`p${String(i)}`),
      reply(`a${String(i)}`),
    ]).flat();

    expect(buildChatWindow(messages).map((entry) => entry.text)).toEqual([
      "p2",
      "a2",
      "p3",
      "a3",
      "p4",
      "a4",
    ]);
  });

  it("leaves out stopped and cut replies, and keeps the person message before them", () => {
    const messages = [
      person("¿Puedo congelarla?"),
      reply("Sí, pue", "stopped"),
      person("¿Y sin horno?"),
      reply("No lleva hor", "cut"),
    ];

    expect(buildChatWindow(messages)).toEqual([
      { role: "person", text: "¿Puedo congelarla?" },
      { role: "person", text: "¿Y sin horno?" },
    ]);
  });

  it("leaves out a reply still streaming and app messages", () => {
    const messages: ChatMessage[] = [
      person("hola"),
      { role: "app", text: "Claude no ha respondido a esto. Prueba a pedirlo de otra forma." },
      { role: "assistant", text: "Ho", status: "streaming" },
    ];

    expect(buildChatWindow(messages)).toEqual([{ role: "person", text: "hola" }]);
  });

  it("carries notApplied on a rejected Adaptation's reply", () => {
    const messages: ChatMessage[] = [
      person("añade cacahuete"),
      { role: "assistant", text: "Te la cambio.", status: "complete", notApplied: "allergen" },
    ];

    expect(buildChatWindow(messages)).toEqual([
      { role: "person", text: "añade cacahuete" },
      { role: "assistant", text: "Te la cambio.", notApplied: "allergen" },
    ]);
  });

  it("trims assistant text to 1,500 code points, counting an emoji as one", () => {
    const window = buildChatWindow([person("hola"), reply("🥚".repeat(1600))]);

    expect(window[1]?.text).toBe("🥚".repeat(1500));
    expect(chatWindowSchema.safeParse(window).success).toBe(true);
  });
});
