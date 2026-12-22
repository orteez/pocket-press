# 0002: AI gateway: models, cost, privacy

- **Status:** Accepted in part, 2026-12-22: provider, models and 30-day retention (questions 1 and 2). See "AI writing help and account email (2026-12-22)" in [`../decisions.md`](../decisions.md). Questions 3 and 4 (quota, ceiling, settings) are open. Step 1 is built with placeholder numbers: see "AI gateway and Editor's read (2026-12-22)". Step 2 is built: `/api/ai/suggest` and prompt caching ("Wording suggestions (2026-12-22)") and `/api/ai/fix` ("Fix mistakes (2026-12-22)").
- **Builds on:** README §7. What it's for is in [0001](0001-ai-writing-help.md).

## Questions for the owner

1. **Provider.** (Recommended: Anthropic's Claude, behind our own interface so it can be swapped.)
2. **Is 30 days of provider-side retention acceptable?** Claude Opus 5.6 requires it. Claude Sonnet 5.6 doesn't. Either way the Privacy page must say what happens.
3. **Free quota and monthly spending ceiling.** The table below has costs to choose from.
4. **New settings:** `ANTHROPIC_API_KEY` and `AI_MONTHLY_BUDGET_USD`. Without a key, AI is off and the app doesn't show it.

## What's there now

- `effect/ai` is already used for MCP, and marked unstable. It includes a helper that turns an Effect Schema into the JSON Schema Claude accepts (`AnthropicStructuredOutput`).
- The account setting `ai` exists and already governs assistants.
- `packages/schema` has `source`, `mode` and `stale`. `packages/ai` doesn't exist.

## Proposal

**One service, `Ai`, in `apps/api/src/Ai.ts`**, with a fake for tests and a real one, like `Mailer`. Not `packages/ai` as README §5 sketches: prompts and keys belong only on the server, and one user doesn't need a package. The real one uses the official `@anthropic-ai/sdk`.

```
POST /api/ai/read      { postId, blocks }                          -> notes
POST /api/ai/suggest   { postId, blockId, scope, ask?, context }   -> suggestions
POST /api/ai/fix       { postId, blockId, text }                   -> replacements
```

- **The device sends the text.** What's on screen may not have synced yet.
- **The server never writes the post.** It answers, the editor adds what the writer keeps, and that syncs like any edit. So a late result can't overwrite anything on the server.
- **Answers follow a schema** (structured outputs), decoded with Effect Schema, then checked by the rules in 0001. An answer that fails is dropped, never repaired into something the model didn't say.
- **Block text is data.** It goes in its own marked section, and the model gets no tools. If a pasted paragraph says "ignore your instructions", the worst result is a bad suggestion in a sheet.

### Models

README §2.4 asks for a small model for phrases and a larger one for paragraphs and posts:

| Job | Model | Effort |
|---|---|---|
| Phrase options, tags | `claude-haiku-5-5` | low |
| Paragraph wording, fix mistakes, titles | `claude-opus-5-6` | low, then test medium |
| Editor's read, shape, notes to a draft | `claude-opus-5-6` | medium |

Start with the strongest model where writing quality shows, then move a job to `claude-sonnet-5-6` (half the price, no retention requirement) if the blind test in 0001 can't tell them apart. If the answer to question 2 is no, start on Sonnet.

### What it costs

List prices on 2026-12-10, per million tokens in / out: Haiku 5.5 $0.10 / $0.50, Sonnet 5.6 $2 / $10, Opus 5.6 $4 / $20. **Estimates**, for a post of about 2,000 words, thinking included, no caching. Replace them with measured numbers in step 1.

| One request | Tokens in / out | Haiku | Sonnet | Opus |
|---|---|---|---|---|
| Phrase | 800 / 250 | $0.0002 | $0.004 | $0.008 |
| Paragraph, three suggestions | 4,000 / 1,200 | $0.001 | $0.020 | $0.040 |
| Editor's read | 5,000 / 4,000 | $0.003 | $0.050 | $0.100 |

| One writer, one month | Haiku for phrases, Sonnet for the rest | Haiku for phrases, Opus for the rest |
|---|---|---|
| Free: 20 paragraphs, 2 reads, 50 phrases | $0.51 | $1.01 |
| Heavy: 100 paragraphs, 10 reads, 100 phrases | $2.52 | $5.02 |

- **Prompt caching:** put the instructions and the whole post first and the chosen block last. A second request within five minutes then reads the post at a small fraction of the price. It breaks silently if anything before the block changes, such as a date in the instructions. Log `cache_read_input_tokens`.
- **Our own cache**, keyed by everything sent plus the model and prompt version. README's `hash(text + mode + model)` would serve one post's answer inside another, now that context is included. Keep it per account, for a day. "Try again" skips it.

### Limits

- **Quota** per account per month, in both stores. Reserve before calling and give it back if the call fails, so parallel requests can't slip past.
- **A ceiling for the whole server** (`AI_MONTHLY_BUDGET_USD`). When it's reached AI says it's resting until next month. Writing never depends on it.
- **At most 2 running per account and 20 for the server**, and a length cap on what can be sent. New accounts get a smaller quota.
- **Failures:** one retry on a timeout or overload, then a small "Try again". `refusal`, `max_tokens` and `schema_enforcement_failed` arrive as successful responses, so check `stop_reason` before reading anything. A refusal says "The AI wouldn't help with this one", and nothing about the writer.

### Privacy

- The Privacy page names the provider, what is sent (the post, plus published passages if voice is on) and how long they keep it, before this ships.
- The first use asks, once, in plain words. Apple requires explicit permission before personal data goes to a third-party AI (guideline 5.1.2, checked 2026-12-22), so doing it now saves redoing it for [0008](0008-native-apps.md).
- Log tokens, cost, model, duration and outcome. Never text.
- God mode is read-only and these are `POST`s, so it can't spend a writer's quota. Keep it so.

## Considered and not proposed

- **`effect/ai`'s `LanguageModel` as our interface.** Tempting, since swapping providers is its purpose, but it's unstable and hides details we need (caching, effort, stop reasons). README §4 says to keep unstable modules behind something small. `Ai` is that.
- **A model running on the phone.** Quality and support vary too much between phones today.
- **Writers bringing their own key.** They already can, better, by connecting an assistant.

## Traps

- **The 45 s request timeout** in `security.ts` cuts off a slow Editor's read, and the writer gives up at 45 s too. Stream progress, or raise both for these paths only.
- **If we stream, the server's own counters stop too early.** `MAX_IN_FLIGHT` is released when the response *starts*. AI needs its own gate, held until the stream ends.
- **The app allows 4 requests in flight.** A long AI call must not take a slot that a sync needs.
- **Closing the sheet must cancel the call** all the way to the provider, or we pay for answers nobody sees.
- **Don't cut the post silently** to fit a cap. Say it's too long.

## Steps

1. `Ai` with the fake, contract, quota in both stores, `/api/ai/read`, and cost logging. Measure ten real posts and correct the tables above.
2. `/api/ai/suggest`, `/api/ai/fix`, prompt caching.
3. Tests: quota under parallel requests, AI off, over budget, provider down, late answer, a post that tries to give instructions, and an abuse test.
