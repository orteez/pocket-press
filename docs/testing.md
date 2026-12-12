# Testing

| Command | What it runs | Time |
| --- | --- | --- |
| `pnpm test` | Vitest: schema rules, editor model and gestures, the post store, and the HTTP API in-process | about 1 s |
| `pnpm test:e2e` | Playwright: builds the writer, then drives it on emulated phones against the real server | about 20 s |
| `pnpm typecheck` | `tsc` for every package and the end-to-end tests | |
| `pnpm test:all` | All three | |

## End-to-end tests

First time on a machine: `pnpm exec playwright install chromium` (add `--with-deps` on Linux without browser libraries).

- `E2E_SKIP_BUILD=1 pnpm test:e2e` reuses the last writer build, for quick reruns of tests that don't need app changes.
- `pnpm test:e2e --headed`, `--debug` or `--ui` to watch a test; `pnpm test:e2e -g "swiping"` to run one.
- `pnpm test:e2e --repeat-each=5` before relying on a new test, to shake out flakiness.
- A failing test keeps a trace in `test-results/`; open it with `pnpm exec playwright show-trace <file>`. Pass `--trace off` to skip recording.

Each test gets its own server (`e2e/server.ts`) on a free port with an empty in-memory store, and its own phones from the `device()` fixture (`e2e/fixtures.ts`). A phone is a separate browser context, so two phones behave like two devices with their own local storage. Fixtures also fail the test on any unexpected page or console error.

Layout:

- `e2e/posts.spec.ts`: posts list, titles, slugs, delete, offline list.
- `e2e/editor.spec.ts`: swiping versions, alt phrases, the version cap, conflicts, preview.
- `e2e/sync.spec.ts`: two phones, offline edits that conflict, recovery after a server restart.
- `e2e/offline.spec.ts`: posts readable offline without being opened, live refresh of the open post (another phone, an assistant), offline edits going up on reconnect, edits surviving the app being closed.
- `e2e/inbox.spec.ts`: quick capture (shortcut URL, share-sheet URL), capture with the app started offline through the service worker, starting a post from fragments, fragments syncing and deleting between phones.
- `e2e/accounts.spec.ts`: sign-in links, privacy between writers, sign out, opening offline.
- `e2e/assistants.spec.ts`: tokens made in the app, an assistant (`e2e/mcp.ts`) adding versions, alternatives and drafts over MCP, revoking.

## API tests

`apps/api/test/http.test.ts` runs the real routes in memory with `HttpRouter.toWebHandler` and plain `fetch` `Request`s: no port, no network. Use it for status codes, validation and error shapes. Use `store.test.ts` for store behaviour, `accounts.test.ts` for sign-in links, sessions and rate limits, and `mcp.test.ts` for the MCP tools (a small JSON-RPC client over the same in-process handler).
