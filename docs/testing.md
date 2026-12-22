# Testing

| Command | What it runs | Time |
| --- | --- | --- |
| `pnpm test` | Vitest: schema rules, editor model and gestures, the renderer, the post store, and the HTTP API (with blog pages) in-process | about 2 s |
| `pnpm test:e2e` | Playwright: builds the writer, then drives it on emulated phones against the real server | about 2 min |
| `pnpm typecheck` | `tsc` for every package and the end-to-end tests | |
| `pnpm test:all` | All three | |

## Local testing

`pnpm dev` starts the API with `DEV_TOOLS=1`, which turns on two shortcuts:

- **Test sign-in.** The sign-in page shows a "Local testing" box: sign in as `dev@pocketpress.test` with one tap, no link, either with the sample posts or with an empty account. `POST /api/dev/sign-in` with `{ "email": "...", "seed": true }` (both optional) does the same from a script.
- **AI.** `AI_FAKE=1 pnpm dev` shows Editor's read and wording suggestions with made-up answers: no key, no cost. Words in a post steer it: `[fake:nothing]`, `[fake:slow]`, `[fake:down]`, `[fake:refusal]`. `e2e/ai.spec.ts` uses the same fake; `apps/api/test/ai.test.ts` checks the real adapter with its `fetch` replaced.
- **Sample posts.** "Add sample posts" at the bottom of the posts list, or `POST /api/dev/seed` with a session cookie, adds five posts covering headings, quotes, lists, dividers, bold and italic, human and AI versions, alt phrases, a conflict to resolve, a long post and an untitled fragment (`apps/api/src/samplePosts.ts`). Posts you already have are left alone, so it's safe to repeat after a server restart wipes the in-memory store.

Dev tools skip invites and sign-in rate limits, so they stay off unless `DEV_TOOLS=1` is set, and stay off even then if an email service or Postgres is configured. When off, `/api/dev/*` answers 404 and the writer hides both shortcuts (`GET /api/status` reports `devTools`). Never set it on a server other people can reach.

## End-to-end tests

First time on a machine: `pnpm exec playwright install chromium` (add `--with-deps` on Linux without browser libraries).

- `E2E_SKIP_BUILD=1 pnpm test:e2e` reuses the last writer build, for quick reruns of tests that don't need app changes.
- `pnpm test:e2e --headed`, `--debug` or `--ui` to watch a test; `pnpm test:e2e -g "swiping"` to run one.
- `pnpm test:e2e --repeat-each=5` before relying on a new test, to shake out flakiness.
- A failing test keeps a trace in `test-results/`; open it with `pnpm exec playwright show-trace <file>`. Pass `--trace off` to skip recording.

Each test gets its own server (`e2e/server.ts`) on a free port with an empty in-memory store, and its own phones from the `device()` fixture (`e2e/fixtures.ts`). A phone is a separate browser context, so two phones behave like two devices with their own local storage. Fixtures also fail the test on any unexpected page or console error.

Layout:

- `e2e/posts.spec.ts`: posts list, titles, slugs, delete, offline list.
- `e2e/editor.spec.ts`: swiping versions, alt phrases, the version cap, conflicts, the themed preview.
- `e2e/publishing.spec.ts`: setting up a blog, publishing, updating and unpublishing, what readers see, tags (syncing between phones, filtering the list, tag pages).
- `e2e/sync.spec.ts`: two phones, offline edits that conflict, recovery after a server restart.
- `e2e/offline.spec.ts`: posts readable offline without being opened, live refresh of the open post (another phone, an assistant), offline edits going up on reconnect, edits surviving the app being closed.
- `e2e/inbox.spec.ts`: quick capture (shortcut URL, share-sheet URL), capture with the app started offline through the service worker, starting a post from fragments, fragments syncing and deleting between phones.
- `e2e/accounts.spec.ts`: sign-in links, privacy between writers, sign out, opening offline.
- `e2e/passkeys.spec.ts`: adding a passkey, signing in with it on two phones, removing it, using Chromium's virtual authenticator. It opens the server as `localhost`, because browsers refuse passkeys at an IP address.
- `e2e/platform.spec.ts`: the static server (JSON 404 under `/api` and `/mcp`, compression) and the service worker starting the cached app when the server answers 502 during a deploy.
- `e2e/assistants.spec.ts`: tokens made in the app, an assistant (`e2e/mcp.ts`) adding versions, alternatives and drafts over MCP, revoking.
- `e2e/connect-app.spec.ts`: an app connecting through OAuth (consent page, sign-in on the way, Cancel, Disconnect). `fake-assistant.mjs` is loaded into the test server and stands in for DNS and the app's website; the server's own checks run unchanged.
- `e2e/account.spec.ts`, `password-and-settings.spec.ts`, `social.spec.ts`, `invites.spec.ts`: the account page and exports (`import.spec.ts`: bringing posts back in), passwords and the AI switch, Google and Apple (against `oidc-mock.ts`), invite-only sign-ups.
- `e2e/compliance.spec.ts`, `god.spec.ts`, `spam.spec.ts`: legal pages, data download, account deletion, reports and takedowns; the owner's read-only view; a refused publish.
- `e2e/archive.spec.ts`, `screens.spec.ts`, `landing.spec.ts`: archiving with Undo, small screen behaviours, what a visitor sees first.
- `e2e/mobile.spec.ts`, `clipping.spec.ts`, `stability.spec.ts`, `transitions.spec.ts`, `haptics.spec.ts`, `editor-glitches.spec.ts`: keyboard and toolbar, text cut off at phone widths, layout shifts, screen transitions, haptics, sheets and pasting.
- `e2e/abuse-client.spec.ts`: the app facing a server that refuses, fails or sends hostile posts.
- `e2e/postgres.spec.ts`: a restart with a real database. Needs `E2E_DATABASE_URL`.

## API tests

`apps/api/test/http.test.ts` runs the real routes in memory with `HttpRouter.toWebHandler` and plain `fetch` `Request`s: no port, no network. Use it for status codes, validation and error shapes. `publishing.test.ts` does the same with the public blog routes added: blog settings, publishing rules, the pages readers get (by path and by subdomain), caching and CSP headers. `packages/renderer/test` covers the HTML itself: escaping, links, themes, feeds and page size. Use `store.test.ts` for store behaviour, `accounts.test.ts` for sign-in links, sessions and rate limits, `passkeys.test.ts` for passkeys (a software security key with real key pairs, and one test per check that can fail), and `mcp.test.ts` for the MCP tools (a small JSON-RPC client over the same in-process handler).
