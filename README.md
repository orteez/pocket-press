# PocketPress

> Write from your phone, swipe between versions, and publish to a site that's truly yours.

PocketPress is a lightweight, mobile-first blogging app: minimal, fast and text-first. It adds three things:

1. **Block-based writing.** Posts are made of blocks instead of Markdown, which suits thumbs and enables variants.
2. **Variants.** Any phrase, sentence or paragraph can hold alternative versions. You swipe between them while drafting and settle on a final version when you publish.
3. **An AI sidecar.** It suggests alternatives next to your text and never overwrites your words.

Each writer owns their space: a custom domain, full export, and their own subscriber list.

> **For the building session:** start with [`AGENTS.md`](AGENTS.md) (repo map, rules, checks). This README is the product and architecture brief. Section 12 is the build order, and section 13 lists the open questions to raise with the owner instead of guessing.

## Getting started

```sh
pnpm install
pnpm dev        # writer on http://localhost:5173 (also on your LAN) + API on :8787, with dev tools on
pnpm test       # unit and API tests (Vitest)
pnpm test:e2e   # end-to-end tests: real server + built writer in Chromium, phone-sized
pnpm typecheck
```

Accounts: one-time sign-in links, email and password, Google/Apple, or a passkey added in Settings. Assistants such as Claude can connect over MCP at `/mcp` (through OAuth, or with a token you copy) to read posts, start drafts and suggest versions, never overwrite: see [`docs/mcp.md`](docs/mcp.md).

CI (`.github/workflows/ci.yml`) runs typecheck, unit tests, end-to-end tests and a Docker build with a smoke test on every push to `main` and every pull request. See [`docs/testing.md`](docs/testing.md).

Deploy: the root `Dockerfile` builds one image that runs the API and serves the writer on port 8080. Without `DATABASE_URL` it runs in **test mode** with an in-memory store that's wiped on restart, and the app shows a warning banner. See [`docs/deploying.md`](docs/deploying.md).

License: [MIT](LICENSE).

Current status: **build steps 1 to 4 are done**, with Postgres storage when `DATABASE_URL` is set. Pictures need a Cloudflare R2 account to be kept, and aren't yet exported or cleaned up. Full export (step 6), importing Markdown and that export, and passkeys are done too. Readers can join a blog's email list and writers can export it; sending to it isn't built. Step 5, AI help, has its first three pieces, on when the server has an Anthropic key: **Editor's read**, notes about a post, **wording suggestions** for a paragraph or list, and **fixing mistakes** in a block. Phrases and titles are next; account email is built, and needs a sending domain and a Postmark account before inviting anyone. [`docs/adr/`](docs/adr/README.md) has a proposal for each part that isn't built, with the questions the owner needs to answer. See [`docs/decisions.md`](docs/decisions.md) for choices made so far, [`docs/deploying.md`](docs/deploying.md#blogs) for how blogs are addressed and cached, and [`docs/spike.md`](docs/spike.md) for trying the editor on a phone.

---

## 1. Product principles

- **The writing experience is the product.** Publishing is just the last step.
- **One screen, your words, swipe for alternatives.** No Markdown syntax, no settings sidebars, no plugin system, no social feed.
- **The AI is an editor, not a ghostwriter.** It only adds variants. The human version stays the default and is always one swipe away.
- **Capture first, shape later.** Mobile writing happens in fragments, so fragments must land instantly, even offline.
- **Ownership.** Custom domain, one-tap export in open formats, an exportable subscriber list, no ads, and no platform branding on paid plans.
- **Light for readers, rich for writers.** All JavaScript lives in the editor. Public blog pages are plain HTML and CSS.

## 2. Core features

### 2.1 Block editor
- Posts are a list of blocks: paragraph, heading, quote, list, image, divider.
- Inline text carries marks: bold, italic, link, code, and `alt` (an inline variant span).
- Markdown is supported for **import and export only**.

### 2.2 Variants
- **Block level:** a block holds `variants[]` and an `activeId`. Swipe sideways on the block to cycle through them, like flipping cards.
- **Inline level:** a phrase becomes an `alt` span with options. Tapping it opens a chip picker.
- Sources: `human` (the writer added an alternative) or `ai` (from the sidecar, tagged with its mode).
- Limit: at most **5 variants per block**. When the limit is hit, ask the writer which one to drop.
- **On publish**, the active variants are snapshotted into an immutable revision. Unchosen AI variants can be pruned from the draft, with a setting to keep them.

### 2.3 Themes
- A theme is **design tokens** (colors, fonts, type scale, spacing, as CSS custom properties) plus a **layout template** (post page, index, about).
- Each blog has a default theme, and each post can override it.
- **Preview while drafting:** a toolbar toggle renders the current draft in any theme inside an isolated frame. It must feel instant, because only the stylesheet changes.
- MVP has about 3–5 strong built-in themes with tweakable tokens. A custom theme builder comes later.
- Custom CSS, when it arrives, is compiled server-side, limited to the blog's own pages, and served under a strict CSP.

### 2.4 AI sidecar
| Scope | Modes |
|---|---|
| Phrase | Synonyms, tone shift, punchier wording |
| Sentence | 3 rephrasings, simplify, fix grammar |
| Paragraph | Tighten, expand, reorder argument |
| Post | Outline from a voice note or fragments, title options, summary, "what's missing" review |

- Results are never applied silently. Those the writer keeps are added as **variants** (see "AI writing help" in [`docs/decisions.md`](docs/decisions.md)).
- Stream results into a bottom sheet.
- Cache by `hash(text + mode + model)` and deduplicate identical in-flight requests.
- Route phrase and sentence work to a small, cheap model, and paragraph and post work to a larger one.
- Rate-limit AI use per user, with a tier-based quota.
- **Stale guard:** if a block's revision changed while a request was in flight, attach the late result as stale or discard it. Never apply it to newer text.
- Prompt safety: treat block text as data. The model may only return variant text that matches a schema.
- Privacy: drafts are never used for training, and the product says so plainly.

### 2.5 Capture
- A quick-capture entry point (app shortcut or share sheet) saves a fragment to an inbox instantly, offline.
- Voice note → transcript → fragment.
- "Shape" turns several selected fragments into an outline or draft through the AI sidecar.

### 2.6 Publishing and ownership
- Every blog starts on a free subdomain: `name.<platform-domain>`.
- Paid plans connect a custom domain with automatic TLS.
- RSS feed and a built-in email subscription for each blog.
- One-tap export: posts as Markdown and HTML, plus images, theme and subscribers (CSV) in a zip.
- Public pages: server-rendered HTML, cached at the edge, roughly 30 KB or less per post page before images.

## 3. Business model

| Tier | Includes |
|---|---|
| Free | Subdomain, full editor, built-in themes, limited AI suggestions per month, small "made with" footer |
| Paid (low monthly) | Custom domain, all themes and token tweaks, higher AI quota, email subscribers, no branding |

Connecting a custom domain is the natural point to upgrade.

## 4. Tech stack

| Layer | Choice | Notes |
|---|---|---|
| Language | TypeScript end to end | One shared data model for client and server |
| Core library | **Effect 4.x** (stable LTS) | Typed errors, retries and schedules, concurrency, Schema. Prefer stable modules and isolate any unstable ones behind small interfaces |
| Editor | **Tiptap** (ProseMirror) with custom nodes for variant blocks and `alt` marks | The riskiest component, so prototype it first |
| Writer app UI | **React** + Vite (no meta-framework) | Behind a login, single-page app |
| Mobile | PWA + **Capacitor** wrappers for iOS and Android | The same editor everywhere |
| Offline storage | IndexedDB (through Effect or a thin wrapper) | Drafts, fragments, outgoing sync queue |
| Backend runtime | **Node** with Effect's HTTP platform | Decided 2026-12-12 (see docs/decisions.md) |
| Database | Postgres. Blocks stored as JSONB, everything else relational | Accessed through Effect's SQL module |
| Public blog rendering | Server-rendered HTML + theme CSS, edge cached | No client framework on reader pages |
| Custom domains and TLS | Cloudflare for SaaS (custom hostnames) | Don't build certificate handling yourself |
| Images | S3-compatible storage (Cloudflare R2) + resize on upload | |
| AI | Hosted model APIs behind an internal AI gateway service | Caching, rate limits, provider swapping |
| Auth | Passkeys + email magic links | |
| Email | Postmark or Amazon SES | Magic links and newsletters |

## 5. Repository layout (monorepo)

```
pocketpress/
  packages/
    schema/        # Effect Schema: Block, Variant, Post, Theme, API contracts (shared)
    renderer/      # Block tree + theme -> HTML (shared by server and editor preview); the built-in themes live here
    editor/        # Tiptap extensions: VariantBlock node, Alt mark, swipe and picker UI
    ai/            # AI gateway client and prompts by mode
  apps/
    writer/        # React + Vite writer app (PWA), wrapped by Capacitor
    api/           # Effect HTTP API: auth, posts, sync, AI gateway, domains, export
    blog/          # Public blog server: tenant resolution by host, cached HTML
  themes/          # Built-in themes (tokens.json + layout templates + CSS)
  infra/           # Migrations, deployment config
```

## 6. Core data model

The definitions below are a starting point. Check the exact API names against the Effect 4.x docs during setup.
(Done: the real definitions, written against Effect 4's Schema API, are in [`packages/schema/src/content.ts`](packages/schema/src/content.ts).)

```ts
// packages/schema/src/content.ts
import { Schema } from "effect"

export const Source = Schema.Literal("human", "ai")

export const AiMode = Schema.Literal(
  "synonyms", "tone", "punchier",
  "rephrase", "simplify", "grammar",
  "tighten", "expand", "reorder"
)

// Inline content: text runs with marks. "alt" marks carry inline variant options.
export const Mark = Schema.Union(
  Schema.Struct({ type: Schema.Literal("bold") }),
  Schema.Struct({ type: Schema.Literal("italic") }),
  Schema.Struct({ type: Schema.Literal("code") }),
  Schema.Struct({ type: Schema.Literal("link"), href: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("alt"),
    altId: Schema.String,
    options: Schema.Array(Schema.String),
    activeIndex: Schema.Number
  })
)

export const TextRun = Schema.Struct({
  text: Schema.String,
  marks: Schema.optional(Schema.Array(Mark))
})

export const Variant = Schema.Struct({
  id: Schema.String,
  content: Schema.Array(TextRun),
  source: Source,
  mode: Schema.optional(AiMode),
  stale: Schema.optional(Schema.Boolean),
  createdAt: Schema.String // ISO timestamp
})

export const BlockType = Schema.Literal(
  "paragraph", "heading", "quote", "list", "image", "divider"
)

export const Block = Schema.Struct({
  id: Schema.String,
  type: BlockType,
  attrs: Schema.optional(Schema.Record({ key: Schema.String, value: Schema.Unknown })),
  variants: Schema.Array(Variant),   // at least 1, at most 5
  activeId: Schema.String,
  rev: Schema.Number                  // increases on every edit to this block
})

export const Post = Schema.Struct({
  id: Schema.String,
  blogId: Schema.String,
  title: Schema.String,
  slug: Schema.String,
  themeOverride: Schema.optional(Schema.String),
  blocks: Schema.Array(Block),
  status: Schema.Literal("draft", "published"),
  publishedRevisionId: Schema.optional(Schema.String)
})

export const ThemeTokens = Schema.Struct({
  colors: Schema.Record({ key: Schema.String, value: Schema.String }),
  fonts: Schema.Struct({ body: Schema.String, heading: Schema.String, mono: Schema.String }),
  scale: Schema.Number,     // type scale ratio, e.g. 1.25
  measure: Schema.String,   // max line length, e.g. "65ch"
  spacing: Schema.Number
})

export const Theme = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  layout: Schema.Literal("classic", "minimal", "magazine"),
  tokens: ThemeTokens
})
```

### Sync and conflict rule (per block)
- The client sends `{ blockId, baseRev, block }`.
- If `baseRev === server.rev`, accept the block and set `rev + 1`.
- If `baseRev < server.rev` (edited on another device), **don't overwrite**. Add the incoming active variant to the server block as a new `human` variant, and flag the block so the writer can pick one. This reuses the variant UI to resolve conflicts, so no CRDT is needed for the MVP.
- Sync is batched (changed blocks only), idempotent through a client-generated `opId`, and resumable after the app is killed.

### Publish
- Publishing creates an immutable `PostRevision` holding the resolved active content of every block and the resolved theme.
- Public pages render **only** from revisions, never from live drafts.

## 7. AI gateway sketch

```ts
// packages/ai/src/gateway.ts (sketch; adjust to the Effect 4.x APIs)
import { Effect, Schedule, Duration, Data } from "effect"

export class AiTimeout extends Data.TaggedError("AiTimeout")<{}> {}
export class AiRateLimited extends Data.TaggedError("AiRateLimited")<{ retryAfterMs: number }> {}
export class AiBadOutput extends Data.TaggedError("AiBadOutput")<{ raw: string }> {}

export const suggestVariants = (input: {
  userId: string
  blockId: string
  baseRev: number
  text: string
  mode: string
  n: number
}) =>
  Effect.gen(function* () {
    yield* Quota.consume(input.userId, input.mode)          // fails with AiRateLimited
    const key = hash(`${input.text}|${input.mode}|${Models.forMode(input.mode)}`)
    const cached = yield* Cache.get(key)
    if (cached) return cached

    const variants = yield* Llm.rewrite(input).pipe(        // deduplicated per key
      Effect.timeout(Duration.seconds(20)),
      Effect.retry(Schedule.exponential("200 millis").pipe(Schedule.compose(Schedule.recurs(3)))),
      Effect.flatMap(validateVariantsSchema)                // fails with AiBadOutput
    )
    yield* Cache.set(key, variants, Duration.hours(24))
    return variants
  })
// The caller checks the block's current rev before attaching results.
// If rev !== baseRev, the results are marked stale.
```

On any failure the editor keeps the writer's text unchanged and shows a small retry chip.

## 8. Custom domains

1. The writer enters their domain. The API creates a custom hostname record with the edge provider.
2. Show the exact DNS records to add (a CNAME to the platform's edge, plus a TXT record for verification).
3. Poll verification with backoff and show the status in the app (pending, verifying, active, failed with the reason).
4. The blog server resolves the tenant by the `Host` header, with a cache and deduplicated lookups.
5. Handle the domain being removed or its DNS breaking: fall back to the subdomain and notify the writer.

## 9. Abuse and safety (needed from day one)

- Sign-up friction for new accounts: verified email, plus limits on publishing volume and outbound links for new accounts.
- A report link on every public page, and an admin queue to unpublish blogs.
- Spam heuristics on publish (link density, known spam domains).
- Keep the shared subdomain's reputation clean, because one spam wave can get the whole platform domain blocklisted.

## 10. Mobile UI requirements

- A formatting toolbar that docks above the on-screen keyboard (test on real devices).
- Swipe for variants must not conflict with text selection or scrolling. Prototype this first.
- AI suggestions and theme previews open in a bottom sheet within thumb reach.
- Theme preview renders in an isolated frame so theme CSS can't leak into the editor.
- Haptic feedback when a variant changes.
- Autosave on every pause, and never show a "save" button.

## 11. What first drafts usually miss (address these)

- Variants piling up without limit → cap at 5 and prune on publish.
- Publishing a half-swapped post → render only from immutable revisions.
- AI results landing on text that has since changed → revision check and a stale flag.
- Losing edits when the app is killed mid-sync → a durable outgoing queue in IndexedDB and idempotent ops.
- Two devices editing the same block → keep both versions as variants.
- Theme CSS escaping its scope → token-based themes, server-compiled CSS, strict CSP.
- Image uploads on weak mobile connections → resize on the device before upload, resumable uploads, placeholders.
- A runaway AI bill from one heavy user → quotas per user and per tier, a cache, and cheap models for small edits.
- Export lock-in → a working export from the first release.
- Custom domain edge cases → verification states, DNS breaking later, fallback to the subdomain.

## 12. Build order

1. **Spike (de-risk the editor):** Tiptap in a PWA on an iPhone in Safari, with a `VariantBlock` node, swipe to cycle variants, and an `alt` inline mark with a chip picker. Done when it feels good on a real phone.
2. **Foundations:** monorepo, `packages/schema`, Postgres migrations, auth (magic link first, then passkeys), API skeleton with Effect.
3. **Drafting MVP:** create, edit and autosave posts, offline storage and sync with the per-block conflict rule, and fragment capture.
4. **Publishing MVP:** renderer package, 3 built-in themes, theme preview toggle in the editor, subdomain blogs, RSS, immutable revisions, edge caching.
5. **AI sidecar:** gateway, sentence and paragraph modes, then phrase modes, plus quotas, caching and the stale guard.
6. **Ownership:** custom domains, export, email subscribers, and paid tier billing.
7. **Apps:** Capacitor wrappers, share-sheet capture, voice notes.
8. **Later:** custom theme builder, custom CSS, analytics without cookies.

## 13. Open questions (raise these with the owner)

Recommendations and costs for most of these are in [`docs/adr/`](docs/adr/README.md). They're proposals, not answers.

- Final product name and platform domain (PocketPress is a working name).
- ~~Bun or Node for the backend runtime.~~ Decided: Node.
- ~~Hosting.~~ Decided: the owner handles hosting; the repo ships a host-neutral Docker image.
- ~~Which AI provider(s) and models for each mode.~~ Decided: Claude (see docs/decisions.md).
- Free-tier AI quota and paid price.
- Whether unchosen AI variants are kept after publishing by default. (Kept for now.)
- The platform domain for blog subdomains (`BLOG_DOMAIN`). Until then blogs live at `/@handle` on the app's own server.
