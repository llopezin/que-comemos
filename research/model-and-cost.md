# Model choice and monthly cost estimate

Resolves #4 (map #1). Sources were checked on **2026-12-02**. All prices are Claude API first-party list prices in USD, global routing, and no Batch API.

## Answer in brief

- **Recommended pairing:** **Claude Sonnet 5.5** (`claude-sonnet-5-5`) generates Recipe Cards and **Claude Haiku 5.5** (`claude-haiku-5-5`) runs the Adaptation chat. The eval comparison confirms or replaces it. Each route gets one named challenger: Haiku 5.5 for generation, Sonnet 5.5 for chat.
- **Monthly cost at 1,000 daily users, recommended pairing:** about **$1,400/month** in the base case. The range runs from about **$800** (light use) to about **$3,900** (heavy use). Sonnet 5.5 on both routes costs about $2,700. Haiku 5.5 on both costs about $140.
- **What drives cost: output tokens, mostly the Recipe Cards and thinking.** Prompt caching of the system prompt saves only **~15–21%**, because output tokens dominate. Caching is still worth doing (it is nearly free), but it is not the main lever. The main levers are model choice per route, effort level, and keeping Recipe Card JSON compact.
- **Every pairing is affordable at this scale. Cost does not decide the choice; the eval does** (100% allergen pass rate, schema validity, Adaptation fidelity).

## 1. Candidate models

Current lineup, from the [Models overview](https://platform.claude.com/docs/en/about-claude/models/overview) and [Pricing](https://platform.claude.com/docs/en/about-claude/pricing) pages (both checked 2026-12-02):

| Model | ID | Input $/MTok | 5-min cache write | Cache read | Output $/MTok | Comparative latency | Default effort | Thinking can be turned off? |
|---|---|---|---|---|---|---|---|---|
| Claude Opus 5.5 | `claude-opus-5-5` | 4.00 | 5.00 | 0.20 (0.05×) | 20.00 | Moderate | `medium` | **No.** `disabled` returns 400 at every effort level |
| Claude Sonnet 5.5 | `claude-sonnet-5-5` | 2.00 | 2.50 | 0.10 (0.05×) | 10.00 | Fast | `high` | Via `thinking: {type: "between_tools"}`, at effort ≤ `high` |
| Claude Haiku 5.5 | `claude-haiku-5-5` | 0.10 ¹ | 0.125 | 0.01 (0.1×) | 0.50 ¹ | Fastest | `medium` | Yes, `disabled` at effort ≤ `high` |
| *Claude Fable 5.2* | `claude-fable-5-2` | 8.00 | 10.00 | 0.20 | 40.00 | Moderate | `high` | No |

¹ Haiku 5.5 prices apply to prompts of 100K tokens or fewer. Above 100K they rise to $0.50 / $2.50. Our prompts are under 5K tokens, so the higher prices never apply.

All four have a 1M-token context window and 128K max output. Context size is not a constraint for this app. Fable 5.2 is excluded: it is twice Opus's price, and the overview positions it for "demanding reasoning and long-horizon agentic work". Neither route here needs that.

The overview describes the models as follows. Opus 5.5 is "for long-running agentic coding and knowledge work". Sonnet 5.5 is "the best combination of speed and intelligence". Haiku 5.5 is "for high-volume, latency-sensitive tasks such as classification, extraction, and routing". Anthropic publishes no Spanish-recipe benchmark, so the quality comparison has to come from our own Eval Cases.

### (a) Recipe Card generation

| | Opus 5.5 | **Sonnet 5.5 (recommended)** | Haiku 5.5 (challenger) |
|---|---|---|---|
| Quality | Highest ceiling. Overkill for 2–4 short recipes? | Strong general reasoning. A good bet for the hidden-allergen case (soy sauce contains wheat) and realistic quantities | Positioned for extraction, not composition. Quality on the hidden-allergen and "messy text" Eval Cases is the open question |
| Latency | "Moderate", plus thinking that can't be turned off. Risks the brief's 20 s high-latency case on ~2.7K output tokens | "Fast" | "Fastest" |
| Cost per request (base case, cached) | $0.059 | $0.030 | $0.0015 |

Generation is the harder task. It is creative composition plus allergen reasoning plus strict schema output, and every Recipe Card the user sees passes through it. A cheaper model that fails the allergen Eval Case is not an option.

### (b) Adaptation chat

| | Opus 5.5 | Sonnet 5.5 (challenger) | **Haiku 5.5 (recommended)** |
|---|---|---|---|
| Quality | Highest | High | Unknown on "make it vegan" fidelity. The Allergen Check in code backstops the safety side |
| Latency | Moderate. Streaming chat feels slow | Fast | Fastest. Best time to first token for a streamed chat |
| Cost per turn (base case, cached) | $0.024 | $0.012 | $0.0006 |
| Refusal handling | Server-side `fallbacks` available | Server-side `fallbacks: "default"` available | **No server-side fallback.** The app must handle `stop_reason: "refusal"` itself (the brief already requires a clear message on a refusal) |

Chat turns are short, so latency matters more than raw capability here. An Adaptation returns a full Recipe Card that is validated with zod and passed through the Allergen Check before it replaces the current card. That second check is why the cheaper model is a reasonable bet on this route.

## 2. Assumptions

Token counts are for the current tokenizer, which all three candidates share. It produces about 30% more tokens than pre-4.7 models for the same text ([Pricing](https://platform.claude.com/docs/en/about-claude/pricing), FAQ). Spanish text was assumed throughout. **Every figure below is an estimate to be replaced by `usage` numbers measured in the eval runs.**

### Traffic

| Assumption | Base | Light | Heavy |
|---|---|---|---|
| Daily active users | 1,000 | 1,000 | 1,000 |
| Days per month | 30 | 30 | 30 |
| Generation requests per user per day (Ingredient List submissions) | 1.5 | 1 | 3 |
| Adaptation chat turns per user per day | 4 | 2 | 10 |
| Monthly generation requests | 45,000 | 30,000 | 90,000 |
| Monthly chat turns | 120,000 | 60,000 | 300,000 |

The heavy column is bounded in practice by the brief's per-person usage limit (a stretch feature) and the per-IP limit.

### Generation request (one call returns 2–4 Recipe Cards; 3 assumed)

| Part | Tokens | Billing |
|---|---|---|
| Cached prefix: tool-use system prompt (286, [Pricing](https://platform.claude.com/docs/en/about-claude/pricing) → Tool use pricing) + output schema (~500) + system prompt (~1,700: role, Spanish style, Recipe Card rules, allergy policy, data-fencing rules) | **2,500** | Cache read, or a 5-minute write on a miss |
| Allergy Profile + Ingredient List + delimiters | **200** | Base input |
| Output: 3 Recipe Cards × ~600 tokens (name, time, servings, ~8 ingredients with quantity and Have/Missing, ~7 steps, allergens) + wrapper | **1,900** | Output |
| Thinking at effort `low` | **800** | Output |

### Adaptation chat turn

| Part | Tokens | Billing |
|---|---|---|
| Cached prefix: tool-use system prompt (286) + `actualizar_receta` schema (~500) + chat system prompt (~1,600) | **2,400** | Cache read, or a 5-minute write on a miss |
| Current Recipe Card (~650) + last 6 messages (~900) + new message and fencing (~150) | **1,700** | Base input. Not cached in the base case (see §4) |
| Output: 50% text-only replies (~250) and 50% with a short text plus a full Recipe Card via `actualizar_receta` (~650) | **450** average | Output |
| Thinking at effort `low` | **300** | Output |

**History bound:** the current Recipe Card plus the last 6 messages (3 exchanges). This keeps the variable part flat at about 1.7K no matter how long the conversation runs. Without the bound, input would grow by about 250–700 tokens per turn.

### Effort and thinking

Both routes are set to **effort `low`**, explicitly, because Sonnet 5.5 defaults to `high`. The thinking-token figures are the **least certain input** in this model. In the base case, thinking is 30–40% of output. The sensitivity rows in §3 bracket it.

### Retries

- **429, 529 and 5xx responses are not billed for tokens.** The SDK and the app's own backoff retry them, and they add latency, not cost.
- **Billed retries** are: a regeneration after zod validation fails (the brief requires one retry with the error message), a regeneration after the Allergen Check discards a recipe, and a mid-stream failure that the user retries.
- The model assumes these add **6% to generation requests and 3% to chat turns** in the base case (10% and 5% in the heavy case). This is deliberately conservative.

### Prompt caching

- The cached prefix (~2.4–2.5K tokens) is above the **512-token minimum** that Opus 5.5, Sonnet 5.5 and Haiku 5.5 require ([Prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching), checked 2026-12-02). Shorter prefixes silently don't cache.
- The cache lasts 5 minutes and "is refreshed for no additional cost each time the cached content is used" (same page). A 5-minute write costs 1.25× base input, and a read costs 0.05× (Sonnet 5.5) or 0.1× (Haiku 5.5).
- Each route sees about 1,500 generation requests or about 4,000 chat turns a day, concentrated around meal times. That works out to several requests a minute, which keeps a 5-minute cache warm all day apart from night-time gaps. The base case assumes a **95% hit rate** on the prefix; the heavy case assumes 80%. The 1-hour TTL (a 2× write) isn't needed.
- **Design constraint for the hit rate:** the prefix must be **byte-identical across all users**. That means no Allergy Profile, Ingredient List, date or user name in `system` or `tools`, a deterministic tool list, and the same model and effort on every request. Caches are also isolated per organization and per workspace. If this rule is broken, the hit rate drops to near zero and costs rise by the "no caching" column below.

## 3. Monthly cost estimate (1,000 daily users, 30 days)

Computed as monthly cost = requests × (prefix × (hit × read + miss × write) + variable × input + (output + thinking) × output price) × (1 + billed retry rate). The script is reproduced in the appendix.

### Base case, by candidate pairing

| Generation / Chat | Per generation request | Per chat turn | Generation / month | Chat / month | **Total, no caching** | **Total, with caching** | Saving from caching |
|---|---|---|---|---|---|---|---|
| Opus 5.5 / Opus 5.5 | $0.0593 | $0.0235 | $2,666 | $2,825 | $6,972 | **$5,491** | 21% |
| Opus 5.5 / Sonnet 5.5 | $0.0593 | $0.0118 | $2,666 | $1,413 | $5,031 | **$4,079** | 19% |
| Sonnet 5.5 / Sonnet 5.5 | $0.0296 | $0.0118 | $1,333 | $1,413 | $3,486 | **$2,746** | 21% |
| **Sonnet 5.5 / Haiku 5.5 (recommended)** | $0.0296 | $0.0006 | $1,333 | $72 | $1,643 | **$1,405** | 14% |
| Haiku 5.5 / Haiku 5.5 | $0.0015 | $0.0006 | $67 | $72 | $174 | **$139** | 20% |

Per-request figures include caching and billed retries.

### Sensitivity: usage and thinking (with caching)

| Generation / Chat | Light (1 generation and 2 turns per user per day; half the thinking) | **Base** | Heavy (3 generations and 10 turns per user per day; 2× thinking; 80% cache hits; higher retries) | Base with thinking off ² |
|---|---|---|---|---|
| Opus 5.5 / Opus 5.5 | $2,750 | **$5,491** | $16,930 | not possible ³ |
| Opus 5.5 / Sonnet 5.5 | $2,137 | **$4,079** | $12,113 | not possible ³ |
| Sonnet 5.5 / Sonnet 5.5 | $1,375 | **$2,746** | $8,465 | $1,993 |
| **Sonnet 5.5 / Haiku 5.5** | **$793** | **$1,405** | **$3,892** | $1,005 |
| Haiku 5.5 / Haiku 5.5 | $70 | **$139** | $427 | $102 |

² "Thinking off" means `between_tools` on Sonnet 5.5 and `disabled` on Haiku 5.5. It is only worth using if the eval shows quality holds without thinking.
³ Opus 5.5 rejects disabled thinking at every effort level. Its floor is effort `low`, with whatever thinking the model chooses.

**Per user:** the recommended pairing costs about **$1.40 per daily user per month** in the base case (about $0.05 per user per day). The generation route accounts for about 95% of that cost.

## 4. Levers not in the base case

- **Cache the current Recipe Card in chat.** A second `cache_control` breakpoint placed right after the Recipe Card block would make that block hit until an Adaptation replaces it. The sliding message window after it still misses. On Sonnet 5.5 chat this could save about a third of the chat input cost. On Haiku 5.5 it doesn't matter.
- **Compact JSON.** Short field names and no redundant fields in the Recipe Card schema reduce output tokens directly, and output is about two-thirds of a chat turn's cost and over 90% of a generation request's cost.
- **Fewer Recipe Cards per request.** The brief allows 2–4. Each card is about 600 output tokens.
- **Batch API (50% off) does not fit.** Both routes are interactive.
- **Fast mode** exists for Opus 5.5 only, at 2× price. It is not relevant unless Opus wins the eval and latency becomes a problem.
- **`inference_geo: "us"`** would add a 1.1× multiplier. It is not needed.

## 5. API constraints that affect other tickets

These come from the claude-api skill (cached 2026-11-03) and the pricing and overview pages above. They shape the AI Client and prompt-design work:

1. **Forced `tool_choice` (`any` or `tool`) returns a 400 on Opus 5.5 and Sonnet 5.5.**
   - Recipe generation should use **structured outputs** (`output_config.format` with the zod-derived JSON schema), or a tool with `strict: true` and `tool_choice: auto`, steered from the prompt.
   - `actualizar_receta` must be `auto` + `strict: true`. The prompt tells the model when to call it.
   - Haiku 5.5 accepts forced tool choice, but a forced call skips thinking.
   - The AI Client interface should not assume forced tool use.
2. **`temperature`, `top_p` and `top_k` are rejected** on these models (non-default values; any value on API version `2026-10-21`). Don't plan sampling settings.
3. **Thinking blocks and the bounded history.** On these models, thinking blocks are bound to the conversation prefix. Rebuilding an earlier turn (for example, swapping in the new Recipe Card at the top of the history, or sliding the message window) invalidates every later thinking block. On accounts created on or after 2026-08-31, replaying such a block returns a **400**. Removing *all* thinking blocks is allowed.
   - Simplest design: the chat rebuilds its bounded context each turn and **does not replay thinking blocks**.
   - Alternative: keep the history append-only and add the updated Recipe Card as an appended `role: "system"` message.
   - The AI Client ticket should choose one of these deliberately.
4. **Refusals.** Sonnet 5.5 and Opus 5.5 support server-side `fallbacks` (beta `server-side-fallback-2026-07-01`). Haiku 5.5 doesn't, so the app handles `stop_reason: "refusal"` itself on that route.
5. **`max_tokens` covers thinking plus the answer.** Size it for both. For example, generation needs roughly 2.7K plus headroom, not just 1.9K.
6. **Cost observability.** Compute cost from `usage.input_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens` and `output_tokens` with the per-model prices in the table above. Keep those prices in configuration next to the model ID.

## 6. What the eval comparison should decide

- **Generation:** Sonnet 5.5 against Haiku 5.5, both at effort `low`. If Haiku passes every Eval Case (100% on allergens, with schema validity and realistic quantities judged by the rubric), the generation cost falls about 20×. Opus 5.5 is a third arm only if Sonnet fails cases.
- **Chat:** Haiku 5.5 against Sonnet 5.5 on the Adaptation Eval Case.
- **Measure, don't estimate.** Record real `usage` (especially thinking tokens) and latency per arm, and re-run the appendix script with those numbers for `DECISIONS.md`.

## Sources (all checked 2026-12-02)

- Anthropic, *Pricing*: <https://platform.claude.com/docs/en/about-claude/pricing>. Per-model input, cache write, cache read and output prices; cache-hit multipliers (0.05× for Opus 5.5 and Sonnet 5.5); Haiku 5.5 prices by prompt length; the tool-use system prompt of 286 tokens; the tokenizer note; batch, fast mode and data residency pricing.
- Anthropic, *Models overview*: <https://platform.claude.com/docs/en/about-claude/models/overview>. Model IDs, comparative latency, default effort, context windows and positioning text.
- Anthropic, *Prompt caching*: <https://platform.claude.com/docs/en/build-with-claude/prompt-caching>. The 512-token minimum for Opus 5.5, Sonnet 5.5 and Haiku 5.5; the 5-minute TTL refreshed on use; organization and workspace isolation; the tools → system → messages hierarchy; at most 4 breakpoints.
- `claude-api` skill (Anthropic, cached 2026-11-03): `SKILL.md` and `shared/model-migration.md` (Opus 5.5, Sonnet 5.5 and Haiku 5.5 sections; preserved thinking and the history-editing check). Thinking and effort rules, forced `tool_choice` 400s, refusal fallbacks, sampling-parameter removal.
- App brief: *¿Qué cocino con esto? Descripción de la app*, Coste y operación, Integración con la API de Claude, Evaluaciones.

## Appendix: cost script

```python
# prices $/MTok: input, 5m write, cache read, output
P = {
 "opus-5-5":   (4.00, 5.00, 0.20, 20.00),
 "sonnet-5-5": (2.00, 2.50, 0.10, 10.00),
 "haiku-5-5":  (0.10, 0.125, 0.01, 0.50),
}
USERS, DAYS = 1000, 30
S = dict(GEN=1.5, CHAT=4, G_PREFIX=2500, G_VAR=200, G_OUT=1900, G_THINK=800,
         C_PREFIX=2400, C_VAR=1700, C_OUT=450, C_THINK=300, G_RETRY=0.06, C_RETRY=0.03, HIT=0.95)

def req(m, prefix, var, out, hit, cached=True):
    i, w, r, o = P[m]
    inp = prefix*(hit*r + (1-hit)*w) + var*i if cached else (prefix+var)*i
    return (inp + out*o)/1e6

def month(gm, cm, s, cached=True, think=True):
    g = req(gm, s["G_PREFIX"], s["G_VAR"], s["G_OUT"] + (s["G_THINK"] if think else 0), s["HIT"], cached)*(1+s["G_RETRY"])
    c = req(cm, s["C_PREFIX"], s["C_VAR"], s["C_OUT"] + (s["C_THINK"] if think else 0), s["HIT"], cached)*(1+s["C_RETRY"])
    return g*s["GEN"]*USERS*DAYS, c*s["CHAT"]*USERS*DAYS

light = dict(S, GEN=1, CHAT=2, G_THINK=400, C_THINK=150)
heavy = dict(S, GEN=3, CHAT=10, G_THINK=1600, C_THINK=600, HIT=0.8, G_RETRY=0.10, C_RETRY=0.05)
```
