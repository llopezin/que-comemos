# Adaptation Chat is rebuilt as one fresh request per turn

Every Adaptation Chat turn is a single-message request: the fixed system prompt and `update_recipe` tool, then one user message holding the current Recipe Card, the Allergy Profile, the last 6 messages (each capped in characters) as fenced plain-text data, and the new request. No earlier assistant content blocks are ever replayed. We chose this because a bounded native multi-turn history must either replay thinking blocks unchanged (impossible once the window drops turns, and it can 400) or strip them (model-dependent behaviour), and chat may move between Haiku 5.5 and Sonnet 5.5 after the evals. It also means a `tool_use` is never continued, so no `tool_result` is owed. And since the browser holds the window and the card (person data lives in the browser), its text is never trusted as `role: assistant`.

## Considered Options

- **Native multi-turn `messages` with a sliding window**: rejected for the thinking-block prefix checks above and because it trusts browser-sent assistant turns.
- **A summary turn**: rejected as an extra call, extra latency and an extra failure mode; listed under "10 more hours" in `DECISIONS.md`.

## Consequences

- Only `system` + tools are cached (≥512 tokens); the cost estimate already assumed this.
- An Allergy Profile change mid-chat simply arrives with the next turn.
- The server re-validates the incoming Recipe Card (Zod + Allergen Check) every turn.
- Eval Cases can include hand-written earlier messages without forging thinking blocks.
