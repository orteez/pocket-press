# AGENTS.md — PocketPress

> Canonical instructions for every AI coding agent in this repo. [CLAUDE.md](CLAUDE.md) (`@AGENTS.md`),
> [GEMINI.md](GEMINI.md) (`@./AGENTS.md`) and [.github/copilot-instructions.md](.github/copilot-instructions.md)
> point here. Edit only this file.

PocketPress is a mobile-first blogging app. Posts are made of blocks, and any block or phrase can hold up to 5
**variants** that the writer swipes between. **Nothing but the writer ever replaces the writer's text:** the AI
sidecar and assistants connected over MCP only *add* variants. The writing experience is the product. Public blog
pages are plain HTML and CSS.

When a choice isn't covered here, decide by that sentence. If it still isn't clear, ask the owner.

## Start here
1. [README.md](README.md) is the product brief (long, so read what you need):
   - §2 features and §6 data model before touching content or sync.
   - §11 lists traps that first drafts usually fall into. Read it before any sync, AI, publishing or theme work.
   - §12 is the build order. Current status is at the top of the README.
   - §13 lists open questions. **Raise these with the owner; don't guess.**
   - **§5 is the *target* layout.** `packages/ai`, `apps/blog`, `themes/` and `infra/` don't exist yet. The real
     layout is the table below. Don't create those folders unless the task is that build step.
2. [docs/decisions.md](docs/decisions.md) logs the choices made so far, oldest first. **Start from the index at its
   top**: it says which entry is current for each topic. Later entries override earlier ones, and what was replaced is
   marked _Superseded_ in place; when you replace a decision, mark the old one too. Follow what is decided and don't re-debate it. When you make a
   new choice, append a dated entry.
   [docs/adr/](docs/adr/README.md) holds **proposals** for what isn't built. Read the one for your task, but it decides
   nothing: while its status is Proposed, ask the owner its questions.
3. The gate is `pnpm test:all`. It must pass before you call anything done.

## Repo map
| Path | What | Notes |
| ---- | ---- | ----- |
| `packages/schema` | Effect Schema: blocks, variants, posts, the API contract (`src/api.ts`) | The contract. The writer uses the client generated from it |
| `packages/schema/src/sync.ts` | `applyBlockOp`: the per-block conflict rule, a pure function | The riskiest code in the repo. Ops are idempotent by `opId` |
| `packages/editor` | Tiptap: `variantBlock` node, `alt` mark, `gesture.ts` (swipe), `shortcuts.ts` | The integrity plugin bumps `rev` on every content change. The stale guard and sync depend on it |
| `packages/renderer` | Block tree + theme → HTML (server and editor preview), built-in themes | Output has no client JS |
| `apps/api` | Effect HTTP API, run as TS directly on Node 22 | `X.ts` is the service + in-memory impl, `XPg.ts` is Postgres |
| `apps/api/src/Db.ts` | Postgres connection and `MIGRATIONS` (append-only array, applied by index) | |
| `apps/api/src/limits.ts`, `rateLimit.ts`, `overload.ts` | Abuse and load limits | Every public endpoint is limited |
| `apps/writer` | React + Vite PWA, no router library | |
| `apps/writer/src/local/` | Offline store: IndexedDB (`idb.ts`), sync engine, resilience | Edits must survive the app being killed mid-sync |
| `e2e/` | Playwright: production server + built writer on emulated phones | `server.ts`, `fixtures.ts`, `shifts.ts`, `mcp.ts` (test MCP client) |
| `perf/` | Speed budget against `perf/baseline.json` | See "Ask first" |
| `docs/` | decisions, proposals (`adr/`), testing, deploying (all env vars), performance, mcp, legal | |

Internal packages export TypeScript source (`"exports": "./src/index.ts"`) and have no build step. Import them by
name (`@pocketpress/schema`), never by deep path. The one extra entry is `@pocketpress/editor/ids`, so the posts
list doesn't load the editor. *(`packages/schema/test/repo.test.ts`.)*

## Commands
```sh
pnpm install                       # Node 22 (.nvmrc), pnpm
pnpm exec playwright install chromium   # once per machine (add --with-deps on bare Linux)
pnpm dev                           # writer :5173 + API :8787, DEV_TOOLS=1 (one-tap test sign-in, sample posts)
pnpm test                          # Vitest: schema, editor, renderer, stores, in-process HTTP and MCP
pnpm exec vitest run apps/api/test/store.test.ts   # one file
pnpm test:e2e                      # Playwright; E2E_SKIP_BUILD=1 reuses the last writer build
pnpm test:e2e -g "swiping"         # one test. Run new tests with --repeat-each=5 to catch flakiness
pnpm typecheck                     # every package + e2e
pnpm test:all                      # typecheck + test + test:e2e: the gate
pnpm perf                          # speed budget
```
The same API tests on Postgres, in a throwaway database (**they empty every table**, so never point them at a real one):
```sh
docker run -d --rm --name pp-test -e POSTGRES_USER=pp -e POSTGRES_PASSWORD=pp -e POSTGRES_DB=pp_test -p 127.0.0.1:55432:5432 postgres:16
TEST_DATABASE_URL=postgres://pp:pp@127.0.0.1:55432/pp_test pnpm exec vitest run apps/api --no-file-parallelism
docker stop pp-test
```

## Hard rules
Each rule names what enforces it. **Rules marked _unenforced_ are checked only in review, so be extra careful.**

- **Only the writer replaces the writer's text.** AI and MCP writes add variants. A late result whose `rev` is
  stale is flagged or dropped, never applied. *(MCP: `apps/api/test/mcp.test.ts`. Editor's read only returns notes: `e2e/ai.spec.ts`. AI that
  suggests wording: unenforced, not built yet.)*
- **Max 5 variants per block** (`MAX_VARIANTS`). Incoming writer text is never dropped. At the cap, evict the
  oldest non-active AI variant first, then the oldest non-active one. *(Schema check + sync tests.)*
- **Sync is per block and idempotent.** Conflicts go through `applyBlockOp`. Both sides' text survives as
  variants and the block gets `conflict: true`. Never resolve a conflict silently. *(schema and `e2e/sync.spec.ts`.)*
- **Publish only from immutable revisions.** Never render a draft that is half swapped. *(`publishing.test.ts`.)*
- **Every store has an in-memory and a Postgres implementation that pass the same tests** (`apps/api/test/layers.ts`,
  run on Postgres in CI). A new store method needs both, plus a migration in `Db.ts`. *(CI "Postgres store" job.)*
- **The contract comes first.** Change `packages/schema/src/api.ts`, then the handlers, then the writer.
  *(typecheck.)*
- **Erasable TypeScript only in `apps/api`**: no `enum`, `namespace` or parameter properties. Relative imports end
  in `.ts`. *(`erasableSyntaxOnly` in `apps/api/tsconfig.json`.)*
- **Effect 4 API, not v3**: `Schema.Literals([...])`, `Schema.Union([...])`, `.check(Schema.isMinLength(1))`, and
  `Result` instead of `Either`. Most examples online are v3. *(typecheck.)*
- **Ids come from `crypto.getRandomValues`** (`packages/editor/src/ids.ts`), never `randomUUID`, which is missing
  over plain http on a LAN IP, where phones reach the dev server. *(`packages/schema/test/repo.test.ts`.)*
- **Security**: sign-in tokens and sessions are stored hashed. Session cookies are httpOnly and SameSite=Lax. A new
  public endpoint needs a rate limit and an abuse test. Public blog pages send a strict CSP and no JS.
  *(CSP: `http.test.ts`, `publishing.test.ts`. Limits: `abuse-*.test.ts`. The rest is unenforced.)*
- **AI calls cost money.** Tests use a fake or an injected `fetch`, never a real key. The fake (`AI_FAKE=1`) works
  only in test mode, and `e2e/server.ts` drops inherited `ANTHROPIC_*` variables. Post text is never logged.
  *(`apps/api/test/ai.test.ts`.)*
- **Dev tools (`DEV_TOOLS=1`) skip invites and rate limits.** They must stay off whenever email or Postgres is
  configured, and `/api/dev/*` answers 404 when they're off. Never weaken that check.

## Recipe: adding an API feature (the most common task)
1. Add the endpoint and its error types to `packages/schema/src/api.ts`.
2. If it stores data: add the method to the store interface, the in-memory impl and the `*Pg.ts` impl, and append a
   migration to `MIGRATIONS` in `apps/api/src/Db.ts`. Migrations are applied by array index, so **never edit,
   reorder or delete an existing entry**. Add a new one.
3. Add the handler in `apps/api/src/handlers.ts`, with a rate limit if the endpoint is public.
4. Add tests:
   - `http.test.ts` for status codes and error shapes (malformed input must return 4xx, never 500);
   - `store.test.ts`, which then runs on both backends;
   - an abuse test if strangers can reach the endpoint.
5. Call it from the writer through the typed client. Add an e2e spec for any user-facing flow.
6. Run `pnpm test:all`. Append to `docs/decisions.md` if you made a choice someone could question.

## Test conventions
- Name tests as behaviour stories: `"a stranger flooding sign-in cannot lock honest people out"`.
- Assert exact values (counts, status codes, text), not "truthy" or `length > 0`.
- API tests run the real routes in process (`HttpRouter.toWebHandler` + `fetch` `Request`s). No port, no network.
- E2E: every test gets its own server (`TestServer.start(env)`, free port, empty store) and its own phones from
  `device()`. Two phones are two devices with separate storage. Any unexpected console error fails the test. If a
  test provokes one on purpose, call `allowErrors(/…/)`. Use `trackShifts` / `watchStep` (`e2e/shifts.ts`) when
  UI arrives late or animates.
- Phones in e2e ask for **reduced motion**, so nothing animates. A test about movement must first call
  `page.emulateMedia({ reducedMotion: "no-preference" })`, or it passes without testing anything.
- A test that needs the in-memory store (dev tools, for example) uses `it.skipIf(usingPostgres)`: CI runs every API
  test on both stores.
- Never use fixed sleeps to wait for UI. Wait for a locator or a network response.

## Ask first (don't just do it)
- **Updating `perf/baseline.json`** (`PERF_UPDATE=1`). Never rewrite the baseline to make a regression pass. Report
  the numbers instead.
- Changing `Dockerfile`, `.github/workflows/`, `pnpm-workspace.yaml`, the root `package.json` or the pinned
  `@playwright/test` version.
- Adding a runtime dependency to `packages/*` (the writer bundle is on a byte budget).
- Anything in README §13 (open questions), and any new env var (it must also be documented in `docs/deploying.md`).

## Working style
- Branch per task. Commit messages are a short sentence-case summary, e.g. `Make Enter faster in long posts`.
- Work only in the checkout or worktree you were started in. Start from an up-to-date `origin/main`: check
  `git status -sb` first, because an old branch can be dozens of merges behind.
- No formatter or linter is configured. **Match the style of the surrounding file**: double quotes, no
  semicolons, two-space indent. Don't reformat lines you didn't change.
- TypeScript is strict, with `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess`. Don't silence them with
  `!` or `as` unless you've proven the value exists.

## Verify before you finish
```sh
pnpm test:all
pnpm perf          # if you touched the editor, posts list, sync, or anything that changes bundle size
TEST_DATABASE_URL=… pnpm exec vitest run apps/api --no-file-parallelism   # if you touched a store or Db.ts
```
Report what you ran and the results, including perf numbers that moved. If something fails for reasons outside
your scope, say so explicitly. Don't skip or delete a failing test to get green.
