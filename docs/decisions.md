# Decisions log

Short records of choices made while building, newest last. Open questions for the owner live in README §13. Proposals for what isn't built yet are in [`adr/`](adr/README.md); they aren't decisions until they have an entry here.

**Adding one:** append `## YYYY-MM-DD: Topic` at the end, say what was chosen, why, and what was left out. If it replaces an earlier choice, mark that text _Superseded_ with the new entry's name, and update this index.

## Index: what's current

| Topic | Read | Status |
|---|---|---|
| Packages, TypeScript, Effect 4 | Toolchain; Backend runtime is Node | Current |
| Blocks, variants, conflict rule | Data model additions | Current |
| Editor, typing, lists, menus | Editor model, then Editor UX pass (2026-12-17), which replaces its shortcuts and paste notes; The slash menu fits the space it has (2026-12-22); The block picker fits the space it has (2026-12-24); Move block buttons (2026-12-22); Enter leaves an empty quote (2026-12-24) | Current |
| Versions UI | The version arrows move into the count (2026-12-24), The incoming version slides in beside the text (2026-12-24), over Choosing how versions are marked (2026-12-22) and Quieter versions; Editor UX pass; Undo for deleted versions; The Undo toast moves to the top while a sheet is open (2026-12-24); Rewrites are shown as plain text (2026-12-24) | Current |
| Alt phrases | Alt opens its field, and marks nothing until there is an alternative (2026-12-24) | Current |
| Storage | Postgres storage (2026-12-14). "In-memory store until Postgres" still describes test mode | Current |
| Image blocks and unknown attrs in the editor | Keeping blocks the editor can't edit (2026-12-22); Images (2026-12-22) | Current |
| Images: storage, upload, limits | Images (2026-12-22) | Built; no R2 account yet, and no export or cleanup |
| Posts list, titles, slugs, tags | Posts list and titles; Tags; Publishing (slugs freeze) | Current |
| Sync and offline | Offline store and background sync, then The writer as a good client (retry timing, parking) | Current |
| Export | Full export as a zip (2026-12-22) | Current |
| Import | Markdown import (2026-12-22) | Markdown files and our own zip built; other services and redirects are not |
| Inbox | Fragment capture | Current |
| Sign-in | Accounts, then Google and Apple sign-in, Passwords and settings, Controlling sign-ups, Passkeys (2026-12-22) | "No passwords" superseded |
| Assistants (MCP) | MCP for assistants; Assistant tools for big libraries (2026-12-22); OAuth for assistants (2026-12-22) | Current; OAuth not yet tried with a real assistant |
| Publishing, themes, series | Publishing; Series; Mobile polish; Public blog pages under load (caching); Accent colour, the free theme tweak (2026-12-22); Options on the publish sheet (2026-12-24); A published post's one action is passing the link on (2026-12-24) | Current; paid tweaks and custom CSS aren't built |
| Which hosts answer, feed ids | Unknown hosts and feed ids (2026-12-22); Publishing (subdomains) | Current; custom domains themselves aren't built |
| Limits and abuse | Abuse limits for strangers; Limits on one account; Staying up under abuse | Current |
| Spam checks, new-account limits | Spam checks on publish (2026-12-22) | Current |
| Reader counts (analytics) | Reader counts (2026-12-22) | Built; edge-cached views aren't counted |
| Legal, takedowns, god mode | Legal and safety basics; God mode | Current |
| Colours, dark mode | Dark mode follows the phone (2026-12-24); Light mode text meets 4.5:1 (2026-12-24) | Current |
| Writer bundle size | Writer bytes back within the JS budget (2026-12-22); docs/performance.md | Current |
| Tests and local testing | Test suite; Dev tools (2026-12-22) | Current |
| AI writing help | AI writing help and account email; AI gateway and Editor's read; Wording suggestions; Fix mistakes (all 2026-12-22) | Editor's read, suggestions and fixes built; quota and ceiling are placeholders |
| Account email | AI writing help and account email (2026-12-22), then Postmark mailer, then Invitations, account notices and bounces (all 2026-12-22) | Built; sending domain open |
| Email subscribers | Email subscribers, step 1 (2026-12-22) | Sign-up, confirmation, list, export and unsubscribe built; sending, its postal address and provider stream are not |
| AI quota and price, custom domains, billing, native apps | Not decided or built. Proposals: [`adr/`](adr/README.md); also README §12 and §13 | Open |

## 2026-12-12: Toolchain
- **pnpm workspaces**, no Turborepo/Nx yet. Packages export TypeScript source directly (`"exports": "./src/index.ts"`); no build step for internal packages until a server app needs one.
- **TypeScript 5.9**, not 7.0. TS 7 (the native port) is out, but 5.9 is the safer default for editor tooling and libraries today. Revisit at step 2.
- **Vitest** for unit tests, `happy-dom` for editor tests that need a DOM.
- **Effect 4.2** (current stable). The brief's §6 sketch used v3 names; the real schema uses the v4 API: `Schema.Literals([...])`, `Schema.Union([...])`, `Schema.Record(key, value)`, checks via `.check(Schema.isMinLength(1), ...)`, and `Result` instead of `Either`.

## 2026-12-12: Data model additions (packages/schema)
- `Block.variants` is checked at the schema level: 1 to `MAX_VARIANTS` (5).
- `Block.conflict?: boolean` added: set by the sync conflict rule so the UI can ask the writer to pick (README §6 says "flag the block"; this is the flag).
- `ResolvedBlock` added: what a published revision stores per block (active content only, `alt` marks collapsed).
- The sync conflict rule is a pure function, `applyBlockOp`, so the API can wrap it in a transaction and it's unit tested without a database. At the cap, a conflict evicts the oldest non-active AI variant first, then the oldest non-active one; incoming writer text is never dropped.

## 2026-12-12: Editor model (packages/editor)
- One ProseMirror node, `variantBlock`, for paragraph/heading/quote (the type is an attribute). Its **live content is the active variant**; the other variants live in a node attribute. Swapping writes the live text back into the active variant, then loads the target. This keeps normal ProseMirror editing (typing, marks, undo) working unchanged on the visible text.
- Dividers use Tiptap's `horizontalRule` with a `blockId`. **List and image blocks are not in the spike** (they come with step 3). _Superseded for lists: see below; images are still to come._
- A plugin keeps blocks well-formed after every transaction: unique `blockId`s (Enter/paste clone attributes, so the copy becomes a fresh one-variant block), at least one variant, and `rev + 1` whenever a block's content changes. The AI stale guard and sync both rely on `rev`.
- An `alt` span's visible text is the truth for its active option, so editing the phrase in place updates that option.
- Swipe rules are in `packages/editor/src/gesture.ts` (touch only; locks only on a clearly horizontal move before long-press and with no selection; `touch-action: pan-y`). Desktop and accessibility fallback: ‹ › buttons on each multi-version block and Alt+←/→ (_superseded: Mod+Alt+←/→, Editor UX pass_).
- Ids use `crypto.getRandomValues`, not `randomUUID`, because the latter is missing over plain http on a LAN IP, which is how a phone reaches the dev server.
- **Typing shortcuts are our own plugin** (`packages/editor/src/shortcuts.ts`), not Tiptap input rules: `# `/`## `/`### `/`> ` at the start of a plain paragraph, curly quotes, `--` → —, `...` → …. Tiptap dispatches the typed character first and gives up if the document then differs, and the integrity plugin always bumps `rev` right after, so no Tiptap input rule (including bold's `**x**`) ever applies in this editor. Fixing that for inline markdown means deciding when `rev` is bumped; not done. _Superseded: inline markdown works since the Editor UX pass._
- Links: the toolbar Link button opens a sheet; `normalizeHref` adds `https://`, turns an email into `mailto:` and refuses other schemes.
- **Lists are one block with one set of versions.** Items are lines of the block's text separated by `\n`, and `attrs.ordered` makes it numbered; the renderer already published this shape. In the editor a newline is a `hardBreak` node (it survives DOM re-parsing, which would collapse a `\n` in plain text), converted both ways in `convert.ts`. Bullets and numbers are decorations before each line, not text. Enter adds an item, Enter on an empty last item leaves the list, Backspace at the start makes it a paragraph. The cost of one set of versions: no alternatives for a single item, and swiping flips the whole list. Pasted `<ul>` is not parsed into a list yet. _Superseded: it is since the Editor UX pass._

## 2026-12-12: Backend runtime is Node
- Owner's call: **Node** (not Bun) for `apps/api` and `apps/blog`, using Effect's Node platform (`@effect/platform-node`).
- The repo pins Node 22+ via `engines` and `.nvmrc`.

## 2026-12-12: In-memory store until Postgres
- Owner's call: while the product is being dialed in, the API runs without a database. `PostStore` is a service interface with an in-memory implementation; the Postgres one replaces it later without touching handlers or the client.
- `DATABASE_URL` unset: in-memory store, a startup warning, `/api/status` reports `storage: "memory"`, and the writer shows a persistent test-mode banner. `DATABASE_URL` set: the server refuses to start until the Postgres store exists, so a misconfigured deploy can't quietly lose data. _Superseded: it now uses Postgres, see Postgres storage._
- The API contract lives in `packages/schema/src/api.ts` (Effect `HttpApi`); the writer uses the generated typed client.
- One process serves `/api` and the writer build (same origin, no CORS). This replaces nginx.
- The API runs its TypeScript directly on Node 22 (type stripping), so `apps/api` has no build step and uses only erasable syntax (`erasableSyntaxOnly`).
- Writer sync (spike-level; replaced by the offline store, see below): drafts are per post (`?post=<id>` in the URL, so a link opens the same draft on another device). Changed blocks are pushed about 0.6 s after typing stops, with the per-block conflict rule; a device without its own copy adopts the server's draft instead of pushing the demo seed.

## 2026-12-12: Posts list and titles
- The writer opens on a posts list (`/`); `?post=<id>` opens a post. No router library: two screens don't need one.
- Posts have a `title` and a server-derived `slug` (ASCII, unique among posts, `untitled` when empty). Until publishing exists the slug follows the title; once a post is published its slug should freeze so links don't break.
- Titles sync with the blocks; last write wins. Titles are short and rarely edited on two devices at once, so they don't get the variant-based conflict treatment.
- The list merges the server's posts with the device's own copies, so it works offline and after a test-mode wipe. Deletes made offline are retried on the next visit.
- A new post nobody wrote anything in is discarded when you go back, so empty "Untitled" posts don't pile up.
- The demo post is only created on a device's very first run, and only when the server has no posts either. It is uploaded straight away, so a second device finds it rather than making its own.
- Opening a post this device has no copy of keeps the editor read-only until the server's copy arrives, and the syncer never adopts the server copy over edits made since its last push.
- No accounts yet, so the list shows every post on the server. That's fine while testing alone; accounts must come before sharing a deployment. (Done: see Accounts below.)

## 2026-12-12: Test suite
- Three layers: Vitest unit tests (schema, editor, store), in-process HTTP tests that run the real API routes against fetch `Request`s (`HttpRouter.toWebHandler`), and Playwright end-to-end tests.
- End-to-end tests run the production server (`apps/api` serving the built writer), not Vite, so they cover what ships. Each test starts its own server on a free port with an empty in-memory store, so tests are independent, run in parallel, and can restart the server to test recovery.
- Phones are emulated (iPhone 14 viewport and touch in Chromium); swipes are real touch events sent through the Chrome DevTools Protocol.
- Every test fails on unexpected page errors or console errors.
- `@playwright/test` is pinned to an exact version so the browser build matches across machines.

## 2026-12-12: Accounts
- Magic-link sign-in, no passwords (_superseded: see Google and Apple sign-in, and Passwords and settings_). `POST /api/auth/link` makes a one-time token (15 minutes); the link opens the writer at `/?signin=<token>`, which posts it to `/api/auth/verify` and strips it from the address bar. Opening the link doesn't sign in by itself (a `GET`), so mail scanners that prefetch links can't use it up.
- Owner's call: no email provider yet. The `Mailer` service logs links, and while it does, the API returns the link to the browser that asked and the sign-in screen shows it with a warning. Postmark or SES plugs in behind `Mailer` later. `SIGN_IN_ALLOWLIST` limits who can sign in meanwhile.
- Sessions are random tokens in an httpOnly, SameSite=Lax cookie (`pp_session`), 30 days, `Secure` on https. Sign-in tokens and sessions are stored hashed.
- Rate limits on link requests: 5 per email and 200 server-wide per 15 minutes. Per-IP limits wait for a known proxy setup, since behind a host's proxy every request has the same address. _Superseded: see Abuse limits for strangers._
- Every post belongs to a user. Another user's post id answers 404, for reads, syncs and deletes alike. Slugs are unique per user, since each writer gets their own blog.
- `Accounts` is in memory like posts, until Postgres (_superseded with `DATABASE_URL` set: see Postgres storage_). A restart signs everyone out; the writer keeps drafts on the device, keyed by email (which survives a restart, unlike the user id), and re-uploads them after the same email signs back in.
- The writer keeps each account's drafts in its own IndexedDB database (`pocketpress:<email>`; `localStorage` before the offline store below), so two people on one phone don't see each other's drafts. Signing out removes that account's drafts from the device, after a warning. Being signed out by the server (expired session, restart) keeps them.
- The last signed-in user is remembered on the device so the app opens offline.

## 2026-12-12: MCP for assistants
- Owner's call: assistants get versions only. They can list and read posts, create drafts, add AI versions to blocks and add alternative wordings to phrases. They can't edit or delete the writer's text, change the chosen version, or remove versions. This keeps README §1's "AI is an editor, not a ghostwriter": everything an assistant adds is marked `ai` and is one swipe away, never the default (a draft the assistant created is AI-written by definition, and labelled so).
- Effect's `McpServer.layerHttp` serves Streamable HTTP at `/mcp` in the same process. Auth is a personal access token (`ppat_…`, stored hashed) in `Authorization: Bearer`, checked by router middleware before any MCP processing; a bad token gets a plain 401. Tokens are created and revoked in the app (Assistants screen, `/api/tokens`). OAuth for MCP can come later; tokens work with every client today. _It has: see OAuth for assistants (2026-12-22)._
- Assistant writes go through `PostStore.updateBlocks`, a compare-and-set on the block's rev that never sends a block order, so they can't delete a block a phone just added. If a phone saved the block between the assistant reading and writing it, nothing is written (`BlockMoved`) and the tool re-reads the block and applies its change again (up to three tries, then asks the assistant to retry). It never goes through the conflict rule: that would file the writer's own older text as a new "human" version, or the assistant's text as the writer's.
- At the 5-version cap `add_version` refuses rather than evicting an older AI version: the writer decides what goes.
- Browser `Origin` headers are refused on `/mcp` (no `allowedOrigins`), so a web page can't drive it with a stolen token.

## 2026-12-12: Offline store and background sync
- Drafts live in IndexedDB, one database per account and one record per post. Each record holds the device's blocks and title plus what the server last confirmed (per-block revs and content, order, title, server version). "Unsynced" is simply "differs from what the server confirmed", so there is no separate queue that can drift out of step: a record is its own queue entry, and every write is one atomic read-modify-write.
- One sync engine per signed-in account, not one per open editor. It pulls first (fetching only posts whose server `version` changed), then pushes every post with unsynced changes, so edits made offline go up on reconnect without opening the post. It runs on start, on `online`, when the app comes back to the foreground, every 15 s while visible, and shortly after each local save; failures back off up to a minute (_superseded: up to 5 minutes with jitter, see The writer as a good client_).
- Pulling first matters: pushing a post the server lost (test-mode restart) before learning that would recreate it without its title.
- Server changes merge three ways per block (`mergeBlocks`: last confirmed vs here vs server). Different blocks changed on each side both land; one block changed on both sides keeps both texts as versions with the usual conflict mark; a block deleted on one side and edited on the other is kept.
- Blocks compare by content with keys sorted (`blockKey`), since the editor and the server build the same block with keys in different orders.
- The open editor saves into the store (0.6 s after typing stops, or at once when the app is backgrounded) and takes in changes from the store block by block, replacing only blocks that differ, so the cursor stays put. Changes taken in this way aren't added to undo history, and aren't saved back.
- The list syncs every post, not just opened ones, so a post written on another phone can be read offline here.
- In test mode, a server restart wipes posts. A device notices the new server epoch and re-uploads its copies with no user action; with a real database, a post missing from the server was deleted elsewhere and is dropped here unless it has unsynced edits.
- Drafts from the earlier `localStorage` format are moved into IndexedDB on first start.

## 2026-12-12: Fragment capture (inbox)
- A fragment is plain text (up to 10,000 characters) in an inbox, separate from posts. Capture is one text box, focused on arrival, saved to the device on every pause (0.3 s, or at once when the app is backgrounded), so there is no save button and a killed app keeps it. "+ Another" moves straight to the next fragment without the keyboard dropping.
- Entry points today: the Inbox link on the posts list; the installed app's home-screen shortcuts ("Jot a fragment", "Inbox"); and the share sheet through the web manifest's `share_target` (`/share?title=&text=&url=`, stored as text then link). Shortcuts and share target work for the installed app on Android; iOS doesn't offer them to web apps, so share-sheet capture there waits for the Capacitor wrapper (step 7). Voice notes also wait for step 7.
- Fragments sync like posts, from the same IndexedDB database and the same engine cycle, but simpler: the whole inbox is listed each cycle (it's small), and the later edit wins by the device's `updatedAt`. Fragments are short and rarely edited on two phones at once, so they don't get per-block conflict handling. A device's clock being off can make an older edit win; acceptable for notes.
- "Start a post" puts the selected fragments, oldest first, into a new draft (one paragraph per line) and marks them used, in one IndexedDB transaction. Used fragments leave the inbox but are kept under "Used in posts", linked to the post, rather than deleted: nothing captured disappears without the writer deleting it.
- README §2.5's "Shape" (fragments into an outline through the AI sidecar) waits for step 5. Meanwhile an assistant connected over MCP can do it: `list_fragments` is read-only, and the assistant drafts with `create_draft`. It can't change or clear the inbox, in line with "versions only".
- A service worker (`apps/writer/public/sw.js`, hand-written, no plugin) caches the app shell so the app starts with no connection: network first for pages (falls back to the cached app after 3 s or when offline), cache first for fingerprinted `/assets/*`, and it never touches `/api` or `/mcp`. Each successful page load re-caches index.html and the files it references and drops older ones. Production builds only.

## 2026-12-12: Publishing (build step 4)
- `packages/renderer` turns resolved blocks and a theme into HTML strings: post page, index, tag page, 404 and an RSS 2.0 feed (full post in `content:encoded`). No DOM and no framework, so the server renders public pages with it and the writer's preview uses the very same code. Pages carry no JavaScript and are well under README §2.6's 30 KB (a test checks every theme).
- Three built-in themes, `paper` (classic: centered, serif), `plain` (minimal: sans-serif, dates beside titles) and `night` (magazine: dark, large type, cards). A theme is tokens (CSS custom properties) plus a layout; every layout shares one markup and differs only in CSS. Fonts are system stacks, so no web fonts are loaded. The stylesheet is inlined in each page and allowed by hash in a strict CSP (`default-src 'none'`), so a page is one request and nothing else can run.
- **Revisions.** Publish snapshots the server's draft (chosen versions, alt phrases collapsed, title and tags) into an immutable revision; public pages render only from the latest revision. The writer sends the draft version they reviewed and the server refuses (`DraftChanged`) if another device or an assistant changed it since, so unseen text never goes out. Before that, the app saves and syncs the post and won't publish from an unsynced device.
- **Addresses.** One blog per writer, with a handle (3–30 lowercase letters, digits, single dashes; two reserved tiers: infrastructure names like `www`, `api`, `ns1` nobody can take, and official names like `docs`, `blog`, `status` only admins can; the app's own subdomain label is refused too). A post's slug is fixed at first publish and survives renames and unpublishing, so links don't break; the draft slug keeps following the title. Changing the handle moves the blog and old links stop working (the form says so).
- **Subdomains.** With `BLOG_DOMAIN` set, blogs are `handle.<domain>`, resolved from the `Host` header by global router middleware, and nothing else (the app, `/api`, `/mcp`) answers on those hosts. Without it, blogs are at `/@handle` on the main server, which needs no DNS and is what tests use. _Since Unknown hosts and feed ids, a host that is neither gets a 404 instead of the app when `PUBLIC_URL` is set._ The writer's service worker leaves `/@…` alone.
- **Caching.** `s-maxage=60, stale-while-revalidate=600` plus an `ETag` (and `304`s): an edge can cache pages for a minute and republishing needs no purge API. A purge-on-publish hook can come with a real CDN.
- Per-post theme override (README §2.3) is set in the publish sheet and stored on the revision. The preview in the editor uses the post's theme, else the blog's, and can switch between themes on the spot.
- Unpublishing keeps the revisions (_the latest 10 since Limits on one account_) and slug; deleting a post forgets them. Unchosen AI versions are **kept** in the draft after publishing for now (README §13 open question).
- Assistants can't publish: MCP stays "versions only".
- _Superseded: all of this but images is built (Postgres storage, Legal and safety basics, the limits entries); link-density checks are not._ Still to come for step 4's full scope: Postgres storage for blogs and revisions (in memory like everything else until then), a report link and the abuse checks of README §9 (publishing limits for new accounts, link-density checks) before any public launch, and images.

## 2026-12-12: Tags
- A post has up to 10 tags. Tags are normalized the same way on the device and the server (`normalizeTags` in `packages/schema`): no leading `#`, single spaces, lowercase, 32 characters at most, and two tags with the same URL form (`tagSlug`, letters and digits of any script joined by dashes) are one tag.
- Tags sync like the title: sent with the post's sync when they changed, last write wins, and an edit made on this device beats one pulled from the server meanwhile. They're stored on the post (not in blocks), so they never conflict with text.
- Tags are added under the title (Enter or a comma adds one; leaving the field keeps what was typed) and shown in the posts list, which can be filtered by tag. Published posts link to tag pages on the blog.

## 2026-12-13: Quieter versions
- _Superseded in part by "Choosing how versions are marked"._ AI and other versions no longer tint the block or add a row under it. A block with versions shows a thin pager of dots in the left margin (violet for AI, the current one solid); tapping it opens the list of versions. Swiping the block still flips between them.
- _Superseded by "The version arrows move into the count"._ The arrows and the source label ("AI · punchier") sit in a small pill under the block that shows only while the caret is in it, while swiping, on hover (mouse), and always for a conflict that needs a choice.
- Alternative phrases are underlined with a faint dotted line; the tint appears only inside the block being edited.
- Swipes change the text at release (no waiting for an exit animation).

## 2026-12-13: Series
- A series is a group on the blog (title, short description, address fixed at creation). A post joins one when it is published: the publish sheet has a picker and "New series…". Leaving the choice alone on a republish keeps the post where it is; "None" takes it out. A post is in at most one series.
- Readers get a "Part N of M" note and previous/next links on each post, a series page at `/@handle/series/<slug>`, and a Series list on the blog home. Parts run oldest first by first-publish date, so a later edit doesn't reorder a series.
- Only live posts count. A series with none is hidden (404) and numbers close up when a part is taken down.
- Rename and delete live on the blog screen. Deleting a series keeps its posts published; they just lose the series. Limit: 50 per blog.

## 2026-12-13: Google and Apple sign-in
- Standard OpenID Connect authorization-code flow with PKCE, written directly (about 150 lines in `apps/api/src/oidc.ts`) instead of pulling in an auth library: Google and Apple both issue RS256 ID tokens, so the server checks the signature against the provider's published keys, plus issuer, audience, expiry and a per-attempt nonce. Any other algorithm is refused.
- State is single-use, expires in 10 minutes and is tied to the browser by a cookie, so a callback forged from elsewhere is refused. Apple posts back from another site, so its cookie is `SameSite=None; Secure` (HTTPS only).
- Accounts are matched by **verified email** only, so Google, Apple and the emailed link reach the same drafts for the same address, and `SIGN_IN_ALLOWLIST` still applies. A provider email that isn't verified is refused. Apple's private-relay addresses are separate accounts from the person's real address.
- A provider is on when its settings are present; `/api/status` lists them and the sign-in screen shows the buttons. The server won't start with a provider on and no `PUBLIC_URL`.
- Tested against a local stand-in provider (`e2e/oidc-mock.ts`), not the real ones: the first real sign-in on a deployment is the real check of the credentials.

## 2026-12-13: Mobile polish
- Theme choices are live previews: each card is the blog's home page rendered by the same code that serves it (sandboxed frame, phone width, shrunk), using the blog's own name and about line. Used on the blog screen and, with a "Blog's (Name)" choice, in the publish sheet. Rendering them also showed the blog title overlapping its about line in smaller-heading themes (a negative margin tuned for the big one); fixed in the shared stylesheet, so published blogs get the fix too.
- The formatting toolbar is placed from the visual viewport's bottom edge (`offsetTop + height`) rather than `innerHeight` minus its height, which on iOS also counts Safari's own bottom bar and left the toolbar floating above the keyboard. It drops the home-indicator padding while the keyboard is up.
- Blog address: the suggestion from an email never lands on a reserved word (`test@` suggests `test-blog`), and the field says why when an address is reserved or malformed instead of only turning red.
- The posts-list footer stacks (email in full, actions below) and the test-mode banner is one short sentence.

## Passwords and settings

- Creating an account with a password goes through the same emailed link as everything else: `POST /auth/register` stores a scrypt hash with the link, and the hash becomes the account's password only when the link is used. So nobody can sign up (or reset) as an email they don't own, and a password set for an existing account needs the owner's link. "Forgot password" is just registering again.
- A link that sets a password (marked `&password=1`) also needs that password typed when it's opened (`PasswordNeeded` until it is). Otherwise anyone could register *your* email with *their* password, and your one click on an ordinary-looking email would hand them the account. Setting a password ends every other session for the account.
- Password sign-in counts failures per email (10 per 15 minutes; an attempt is counted before the slow check, so parallel guesses can't all slip under the limit), applies `SIGN_IN_ALLOWLIST` like every other way in, and does the same work whether or not the account exists, so it neither reveals which emails have accounts nor allows fast guessing. Google/Apple and links keep working for the same account.
- Settings are per account on the server (`/settings`), because the AI switch must also govern assistants: with AI off, access tokens stop working (they are kept, and work again when it's back on). Versions an assistant already wrote stay in the post.

## Controlling sign-ups

- Three modes (`SIGNUPS`): open, invite, closed. With a database the default is invite, so a real deployment is never accidentally open; without one (test mode, tests) it's open.
- An invite is for one email, works once, and lapses after 14 days. There's no invite code to pass around: the person still proves they own the email with the usual link, so a forwarded invite can't be used by someone else. Re-inviting renews rather than duplicating.
- The check sits where a session is handed out (asking for a link, creating a password account, Google/Apple), not only in the sign-in form, so no way in skips it. A person with an existing account is never locked out by a mode change.
- Admins are named in `ADMIN_EMAILS`, not stored: they can always get in, so a mistake in the invites can't lock the owner out.
- Invites aren't emailed yet because there's no mailer. When one is added, inviting should send the email.

## Legal and safety basics

- **Terms, Privacy and the report form are server-rendered pages** (`/terms`, `/privacy`, `/report`), not part of the app, so a reader, a search engine or a regulator can open them without the app loading and the service worker never answers them with the app shell. The Terms and Privacy text is a **draft written from what the code does**; it says on the page that no lawyer has reviewed it, and bracketed gaps (company name, county, retention periods, email provider) are still to fill in. `LEGAL_UPDATED` in `legal.ts` is the date to bump when the text changes.
- **Deleting an account erases it** (user, sessions, access tokens, settings, sign-in links, invitations, posts, inbox, blog, series, publications) in one request that needs the email typed back. Content goes first and the account row last, so a failure part way leaves an account that can try again. The blog address is free again straight away. Reports about blogs are kept (they are the record of what was asked and done); so are server logs for their normal period. Backups age out on their own schedule: say so in the Privacy page once the retention is known.
- **"Download everything we hold"** (`GET /account/export`) returns the account, settings, blog, series, every post with all its block versions, what's live, the inbox and the *names* of assistant tokens, never anything secret. The older on-device Markdown/JSON export stays: it works offline.
- **Reports** need no account (a reader has none): a script-free form with a hidden honeypot, a per-client and a global rate limit, and the same Origin check as the API. They're stored (memory or Postgres) and shown to admins under Account, then Reports.
- **Taking a blog down is a flag on the writer, not a deletion**: the blog answers `410 Gone` with `noindex` for every page and feed, the writer's drafts and account are untouched, and an admin can put it back. It is keyed by user, so renaming the handle doesn't bring it back. Deleting the account clears it. It is per blog, not per post: per-post removal is the writer unpublishing, or an admin taking the blog down.
- The footer **Report** link on every blog page points at the app's address (`PUBLIC_URL`), so it works on blog subdomains too, and carries the blog and the page.

## Abuse limits for strangers (unauthenticated surface)

Red-teamed with a local flood: before, one script using 8 connections got every honest sign-in a 429 (global budget of 200 per 15 min), 6 requests locked an email's owner out of links, 12 wrong passwords locked them out of passwords, and 60 reports (any made-up blog, any `X-Forwarded-For`) silenced the report form.

- **Who is the client**: `TRUSTED_PROXY_HOPS` (default 0; 1 when `RAILWAY_ENVIRONMENT` is set). With N hops the Nth entry from the right of `X-Forwarded-For` is the address, so a prefix the sender made up changes nothing; with 0 the header is ignored. IPv6 is bucketed per /64.
- **Sign-in links** (per 15 min): 5 per email per address, 15 per email overall (so a stranger can't use up an owner's requests and nobody can fill an inbox), 20 per address, 3000 for the server (only a many-address attack reaches it). Requests turned away because the server is busy are not counted.
- **Password failures** (per 15 min): 10 per email per address, 100 per email overall, 40 per address. An attacker's guesses no longer lock the owner out; link sign-in is never blocked by failed passwords.
- **Password hashing** runs 2 at a time with a line of 48; beyond that people get a friendly "try again in a few seconds" instead of every request waiting behind scrypt on Node's 4-thread pool.
- **Sessions**: at most 50 per account (oldest end first). **Reports**: 5 per address, 30 per blog, 600 overall per 15 min; only existing blogs can be reported; at most 100 open reports per blog and 5000 stored (oldest resolved go first).
- **Memory**: every limiter caps its keys (50,000; the quietest are dropped) and sweeps expired entries; expired links and sessions are swept from memory once a minute and from Postgres every 10 minutes (indexes on `expires_at`, migration 4), not per request.
- **Bodies and connections**: sign-in, OAuth and report requests accept 32 KiB (writers still sync up to 8 MiB); headers must arrive in 15 s, a request in 2 min, idle keep-alive closes after 5 s, 2000 connections maximum. Google/Apple sign-in start: 30 per address per 10 min.
- **Not solved**: a botnet using thousands of addresses can still exhaust the 3000 ceiling, and 15 requests per email per window can still delay an owner's link (they can use a password or Google/Apple). The limits are per process; run more than one server and each has its own counts.

## Limits on one account (durability)

A signed-in account is trusted with its own data, not with the server's disk, memory or time. Limits are generous for a person (a few hundred posts, posts of ~300 blocks) and refuse with typed, friendly errors. Constants live in `packages/schema/src/limits.ts`.

- **Stored**: 2000 posts and 2000 inbox notes per account; 4 MiB per post and 64 MiB of posts per account (JSON as stored); one block at most 400 kB as JSON (its text was already capped at 100k characters, but marks, ids and `attrs` were not) and `attrs` at most 4 levels deep; ids in URLs at most 128 characters; fragment timestamps and `usedIn` capped. Over a limit the server answers `413 QuotaExceeded {kind, limit, message}` and writes nothing. Only updates that make things bigger are refused: shrinking or deleting always works, so a full account can make room. Growth is measured as the new size of each op's block minus the old one, so editing a post near its limit is not double counted. Posts keep a `bytes` column (migration 5) so the account total is one indexed sum, not a scan of the content.
- **Revisions**: publishing keeps the latest 10 revisions per post (only the newest is ever served), and publishing an unchanged draft again replaces its revision. Before, `revisions` grew by a full copy on every publish.
- **Seen ops**: the per-post memory of recent op ids (for idempotent retries) holds at most 1000 results *and* 1 MiB; each result holds a whole block, so 1000 large blocks was ~100 MB in one row. Duplicate ids in `order` are dropped.
- **Rates, per account, in memory per process** (fixed window; `SlowDown 429 {retryAfterSeconds}`): 600 writes/min, 1800 reads/min, 30 publishes/min, 6 account downloads/hour (and one at a time), 120 MCP calls/min (429 with `Retry-After`). Env: `WRITES_PER_MINUTE`, `READS_PER_MINUTE`, `PUBLISHES_PER_MINUTE`, `EXPORTS_PER_HOUR`, `MCP_CALLS_PER_MINUTE`. With several server processes the effective limit is multiplied by the process count.
- **Writer**: a `QuotaExceeded` refusal becomes a `QuotaProblem` (`refused: true`). The sync engine parks such a post (or the inbox) until it is edited (or 30 min pass) without marking the connection offline, and surfaces the refusal reason in the banner. `SlowDown` backs off with jitter and `Retry-After` and notifies the writer in the banner.
- **Not done**: the account download still builds one JSON document in memory (bounded by the quotas to roughly 64 MiB plus inbox, one at a time per account, 2 posts read concurrently); streaming it needs a new response format. Deleting an account is a handful of `delete ... where owner_id` statements and is bounded by the same quotas.

## Public blog pages under load

- **Server-side render cache** (`apps/api/src/BlogCache.ts`, used by `blog.ts`). Every public request used to load all of a blog's live posts (with full revision history in Postgres) and re-render; with 1,000 posts the home page cost ~100 ms of event-loop time and 100 concurrent hits stalled the process for ~10 s (a `?x=1..n` or `If-None-Match` variation defeated every other cache). Now a blog's identity, a text-free digest of its live posts, and each finished page are cached in-process: LRU with a 64 MB byte budget (`BLOG_CACHE_MB`, 0 = off), an entry over a quarter of the budget is never kept, a 5 s TTL (`BLOG_CACHE_SECONDS`), and concurrent identical misses render once. Query strings are ignored and pages are keyed by what they are (not the raw path), so spelling variants share an entry.
- **Freshness.** Entries are valid only under the store's change stamps (`Publishing.stamp`: per writer and per handle), bumped by publish, unpublish, delete, series changes, blog/handle changes, account deletion and admin takedown/restore (`Publishing.touch`). On the instance that made the change, readers and the owner see it immediately, including the 410. The TTL bounds staleness for changes made by *another* instance sharing the database.
- **404s are cheap.** Unknown handle: a count-bounded negative cache (2,000 entries, separate from real pages). Unknown slug/tag/series/page: answered from the cached digest with no store access (one shared 404 page per blog). Paths over 1,024 characters are 404 without parsing.
- **Caps.** Home, tag and series pages show 250 posts a page with Newer/Older links (`/page/N`, N >= 2); lists, series and the sitemap are built from a blog's newest 5,000 live posts (older posts still open at their address); the feed is the latest 20 posts and an item over 250,000 characters of HTML carries its excerpt only. Normal blogs (a few hundred posts) are unchanged apart from the pager appearing beyond 250.
- **Store queries.** The in-memory store no longer scans every writer's posts for each page; Postgres reads only the newest revision (`revisions->-1`) and takes a limit, so a post, feed or tag page no longer drags the whole revision history of every post.
- Known gap: a single published post can still be up to 2,000 blocks x 100,000 characters; the first render of such a post is large (it's not cached above the entry cap). A publish-time size limit belongs with the post-size quotas.

## The writer as a good client, and a careful reader (durability pass)

The app must not hurt its own server when things go wrong, and must not break on data it didn't write. Limits, all in `apps/writer/src/local/resilience.ts` unless noted:

- **Retries back off with jitter**: after the nth failed sync the wait is 2 s doubling to a cap of 5 min (was 60 s), spread between half and the whole of that so phones that failed together (a deploy) don't return together. `Retry-After` (seconds or date, capped at 30 min) is obeyed. Automatic syncs (the 15 s poll, "sync after an edit") wait it out; a button the writer presses, going online, or coming back to the app still tries at once (the first two after a random 0 to 2 s).
- **At most one automatic sync a second** per phone, so typing makes few requests; at most **4 requests in flight** and a **45 s timeout** (5 min for account export) so a server that never answers can't hold the sync loop forever (`api.ts`).
- **The 15 s poll varies by +/-20 %**, and tabs of one account share a "last synced" stamp in localStorage, so ten tabs poll about as often as one (measured 42 requests in 31 s before, 6 after).
- **A refused item is parked, not retried**: any 4xx except 408/425/429 (and any typed API refusal such as a quota) means "this item, as it is, will never be accepted". It is skipped until edited or 30 min pass, the cycle counts as a success, the rest syncs, and a banner says "N posts can't be saved to the server" (plus the reason when the server gave one). Unreadable answers for one post are treated the same. Network errors, 5xx, 408/425/429 back off instead.
- **Posts that come in are checked** (`postProblem`): more than 2000 blocks, 5 versions per block, 5000 pieces per version or 2,000,000 characters (all far past what the server accepts), a title over 1200 characters, or the wrong shape, are not stored. A damaged record already on the device still gets a list row and opens a "this post can't be shown" page with a way back and Delete (hidden in god mode). An error boundary around every screen (and the whole app) turns any other crash, or a screen file missing after an update, into a message with a way out.
- **Pasting** more than 200,000 characters adds the first 200,000 (lines cut at 50,000) and says so; a 5 MB paste froze the tab for over 15 s before.
- **Storage full**: a failed save (IndexedDB quota) keeps the text on screen, shows "out of storage", and retries every 5 s; sync reports it in the banner. localStorage is accessed through `safeStorage.ts`, which never throws.
- **Service worker**: a start page is only cached if it looks like the app and every file it needs arrived (a half-deployed build keeps the previous good copy); an HTML error page answering 200 for a missing file is never cached as that file; files from the previous version are kept one more generation so a tab left open across a deploy can still load its screens.

## Staying up under abuse

Found by attacking a local instance (numbers are the p95 of an honest `GET /api/posts` while the attack ran, before to after): 16 KB of trailing slashes on a blog URL (2000 ms to 41 ms: a `/\/+$/` regex is quadratic, now a loop), a 4 MB deeply nested JSON body to an unauthenticated endpoint (1336 ms and 840 MB of memory to 29 ms and 250 MB), one account's concurrent syncs holding every Postgres connection while queueing on its advisory lock (honest request 700 ms to 166 ms), 3000 slow-header or slow-body sockets, 20000 idle sockets.

Limits, and why:

- Request bodies: 256 KiB everywhere except block syncs and `/mcp` (8 MiB), and 32 KiB for public auth/report forms. A writer's longest honest body is a first sync of a 2000-block post (about 1 MiB). The body is read (90 s allowed) before any permit is taken, so a trickling client holds only its socket.
- HTTP server: headers within 15 s, whole request within 120 s, 100 headers max, 16 KiB of headers, 2000 connections, 1000 requests per socket. A browser needs milliseconds for headers.
- Syncs, exports and `/mcp` calls: 3 run at once, 24 wait; one client (by session cookie) gets 2 running plus 4 waiting, then 429 with `Retry-After`. Public blog cache misses render 4 at once, 40 waiting, then 503 (cache hits skip the gate).
- Postgres: pool of 10, 4 s wait for a connection, 20 s per statement, 10 s lock wait, 30 s idle in transaction; more than 64 callers waiting are refused at once. Each account's syncs queue in the process (1 running, 50 waiting, then 429) before taking a connection, so waiting for the account lock no longer holds one. A busy database is a 503 with `Retry-After`, never a hang. Account export reads 2 posts at a time instead of 8.
- A request still running after 45 s is abandoned (503).

Not done: moving big JSON parsing off the event loop (a worker thread). One 8 MiB sync still blocks the loop for tens of milliseconds.

## God mode (the owner looking at an account)

- **Who:** only emails in `SUPER_ADMIN_EMAILS` (separate from `ADMIN_EMAILS`; owners count as admins too). Admins can't ghost. An owner can't ghost themselves or another owner, and a ghost session is the target's identity, so it can't start another ghost.
- **What it is:** a real session for the target marked `ghost_by` the owner (migration 6, `references users(user_id) on delete cascade`), valid for one hour at most (`GHOST_MINUTES`). It is **read-only on the server**: the Authentication middleware refuses anything but GET/HEAD/OPTIONS (typed `GhostReadOnly`, 403), except leaving and signing out, before applying per-account rate limits (and ghost reads use their own bucket so browsing an account cannot trip the target's limits). So no client bug can write to someone's account through it.
- **Not impersonation by password or link:** nothing about the target's own sign-ins changes, their real sessions are untouched, and ending the owner's own account ends their ghost sessions.
- **On the device:** the view uses its own throwaway IndexedDB (`ghost~<email>`), a pull-only sync engine (never pushes, never seeds the welcome post), no cached "who's signed in" entry, and a banner that is always visible with an Exit button (outside the screen error boundary). Exit (or the hour running out) deletes that copy and the view's preferences from the device.
- **Audit:** every start and exit is written to the `audit` table with who and whose, shown newest first on the God mode screen. The Privacy page says the owner can look, read-only, in those cases.
- **Not done:** the target isn't told (there's no mailer; when there is, email them after a view) (_superseded: they're emailed when it starts, see Invitations, account notices and bounces_), per-page audit of what was opened, and a reason field.

## 2026-12-17: Editor UX pass

Kept Tiptap/ProseMirror as the engine and fixed the main editing, toolbar, and variant friction points:

- **Typing & keyboard:** `TypingShortcuts` now handles inline `**bold**`, `*italic*`, `` `code` `` (explicitly resetting `storedMarks`, preserved across `blockIntegrityPlugin`'s `rev` bumps), and `---` dividers. Variant cycling moved from `Alt+←/→` (which hijacked macOS word navigation) to `Mod+Alt+←/→`. `VariantBlockView` caches its meta render key so typing no longer rebuilds `.pp-meta` DOM nodes on every keystroke, and switching between paragraph and list reuses the NodeView.
- **Lists & paste:** `transformPastedHTML` flattens pasted `<ul>`/`<ol>` into PocketPress's single-block list shape while preserving inline marks; Enter on an empty middle list item splits the list around a plain paragraph; Backspace at offset 0 of a heading, quote, or list converts it back to a paragraph.
- **Title ↔ Body flow:** restored `Tab` order on title and tags, wired `ArrowUp` at the top of the first block (and `Backspace` in an empty first block) to focus the title, and `ArrowDown` at the end of the title to enter the body.
- **Formatting & menus:** replaced blind block-type cycling with an explicit `BlockPicker` popover (Paragraph, H2, H3, Quote, Bulleted list, Numbered list, Divider), added a live-filtered `/` `SlashMenu`, added a fine-pointer desktop `SelectionMenu` bubble bar (kept off touch phones so it never collides with the OS Cut/Copy/Paste callout), and gave the toolbar uniform SVG icons, an inline Code toggle, and a live version count badge.
- **Variants & `alt` phrases:** tucked `.pp-pill` inside multi-variant blocks' own bottom padding so it never covers the next paragraph (_superseded: there is no pill, see The version arrows move into the count_); disabled swipe capture on single-variant blocks so diagonal scrolls never wobble; added a live peeking preview of the incoming version while swiping; replaced the keyboard-bouncing bottom sheet for `alt` spans with a non-focus-stealing inline `AltPopover`; autofocused `LinkSheet`; and added word-level LCS diffs (`wordDiff.ts`) inside `VariantSheet`.

## 2026-12-14: Postgres storage

Written down on 2026-12-22 from the code; it was built without an entry.

- `DATABASE_URL` set: posts, inbox, blogs, revisions, accounts, sessions and tokens live in Postgres. Each store is one service interface with an in-memory and a `*Pg.ts` implementation, and the API tests run on both, so they can't drift apart.
- Plain SQL through a thin `Db` service, no ORM. A post is one row: its blocks are JSONB, because they are always read and written together, and the conflict rule stays the pure `applyBlockOp` run inside a transaction.
- Migrations are an append-only array in `apps/api/src/Db.ts`, applied by position on startup. An entry that has shipped is never edited, moved or removed.

## 2026-12-22: Undo for deleted versions, and dev tools

- Deleting a version happens at once and offers Undo in the shared toast, which outlives the sheet. Undo puts it back in the same place, in use again if it was. At the version cap there is no Undo: the delete makes room for the new version straight away.
- `DEV_TOOLS=1` (set by `pnpm dev`) turns on a one-tap test sign-in and sample posts. Both skip invites and rate limits, so they stay off whenever a mailer or a database is configured, whatever the variable says, and `/api/dev/*` then answers 404.
- The writer learns about them from the status the sync engine already fetches, not from a request of its own.

## 2026-12-22: Assistant tools for big libraries

- `list_posts` and `list_fragments` return a page (`limit`, `offset`, 50 by default, 200 at most) with the `total` and a `nextOffset` while there is more, and take a `query`. An account may hold 2000 posts and 2000 notes of 10,000 characters: all of it in one answer would swamp an assistant's context. They return an object rather than a bare array, which also gives clients MCP's structured content. The filtering is done over the owner's list, so the stores need nothing new.
- `create_draft` can write lists (one item per line, `ordered` for numbers) and level 3 headings, and `read_post` reports both plus tags and whether the post is archived, so a draft can use every text block the editor has.
- Unchanged: assistants only add. No publishing, deleting, choosing or editing.
- **Not done:** OAuth for `/mcp`. Clients that only accept OAuth can't connect yet; personal access tokens cover the rest. _Superseded: see OAuth for assistants (2026-12-22)._

## 2026-12-22: Writer bytes back within the JS budget

- **Sign-in loads on demand.** A phone that's already signed in never shows it. With nobody signed in it's fetched alongside the server's "who am I" answer.
- **The other on-demand screens are one chunk** (`apps/writer/src/screens.ts`; add a new screen there). They were already fetched together when the phone goes idle, and ten small files compress worse than one. The editor stays on its own.
- `@tiptap/extensions` is imported by subpath, which drops the drop and gap cursors we never registered. Vite's module-preload polyfill is off: the app preloads nothing from `index.html`, and browsers without `modulepreload` still load every script.
- **Left alone:** CSS is still over (8,040 B gzip against a budget of 6,752). No rules are dead; the growth is styling for features (mostly the 2026-12-17 editor menus, then god mode and dev tools). The baseline was not rewritten.

## 2026-12-22: Full export as a zip

README §2.6 and §11. **Export everything (.zip)** on the account screen builds the archive on the phone from the device's copy, so it works offline. The Markdown and JSON buttons stay.

- **Contents:** `manifest.json`, `posts/<name>.md` and `.html` for every post (archived included, deleted not), `theme/theme.css` and `theme/tokens.json` for the blog's theme. Posts hold the version in use; the other versions are only in the JSON export. Images and subscribers don't exist yet, so they aren't there.
- **HTML** comes from `packages/renderer` (`renderExportPage`): the blog's article markup with its theme inlined, the post's own theme if published with one, and no links that need the server.
- **Markdown** keeps bold, italic, code, links, heading levels and list numbers. Text that looks like Markdown is escaped, and where `*` can't express a mark (CommonMark's flanking rules) it uses `<strong>` or `<em>`.
- **Names:** a published post's file is its web address; others come from the title, keeping letters of any script. Repeats get `-2`, `-3`.
- **Theme and addresses offline:** the account screen saves the blog and its publications on the device when it hears them. An export from a phone that never has uses the default theme, and the manifest says `"blog": null`.
- **Zip:** written by hand (`apps/writer/src/export/zip.ts`), stored without compression, UTF-8 names, no ZIP64. The export code is loaded only when a file is asked for.
- **A damaged post** that can't be laid out goes in as `posts/<name>.json`, listed with `data` in the manifest.

## 2026-12-22: Passkeys

- **They only add a way in.** A signed-in writer adds, names and removes passkeys in Settings (at most 20). There is no passkey sign-up, so the sign-up policy and invites have nothing new to check, and the emailed link always works, so removing the last passkey locks nobody out.
- **Signing in asks for no email.** Passkeys are made discoverable, so the browser shows the accounts it holds and the server learns who it is from the one picked. The challenge is the same for everyone, and every failure gives the same answer (an unknown passkey is checked against a dummy key), so nothing says who has an account. `SIGN_IN_ALLOWLIST` applies as for passwords.
- **Checked on the server with `node:crypto`** (`apps/api/src/webauthn.ts`), no library: a single-use challenge valid for 5 minutes, bound to its purpose and, when adding, to the account; the exact origin; the RP ID hash; user present; not inside another site's frame; the signature (ES256 or RS256); and a use counter that must go up when the device keeps one. User verification is asked for (`preferred`) but not required, so a plain security key works.
- **No attestation, and no CBOR.** The browser's `getPublicKey()` gives the key in a form Node reads. That is sound here: without attestation nothing is signed when a passkey is added, so even a full parse would only be taking the word of a browser that holds the writer's session. The server still checks that the id and the key's own numbers appear in the authenticator's data, so a passkey that could never sign in isn't stored.
- **Which site:** the origin and RP ID come from `PUBLIC_URL`. Without it the request's Host is believed only in test mode (in-memory store, no email service); a real server without `PUBLIC_URL` has no passkeys. No new setting. A passkey belongs to that host name: **changing the host in `PUBLIC_URL` strands every passkey** (people sign in by link and add a new one). Browsers refuse passkeys at IP addresses, so a phone on the dev server's LAN address isn't offered them; `localhost` works.
- **Limits** (per 15 min): 60 challenges per address (or per account, when adding), 3000 for the server, 40 failed sign-ins per address. They are separate from the link and password limits, so none can use up another.
- **Stored:** the public key, credential id, name, counter and dates (migration 7), challenges hashed. Deleting the account erases them, the account download lists names only, and god mode can see the list but not change it.
- **In the writer** only the sign-in button and the API contract are in the first download; the rest loads on demand.
- **Setting or resetting a password removes every passkey**, along with every other session. Otherwise someone who once got in could add a passkey and keep the way back. It happens on a first password too, since that is also what an owner who never had one would do to lock someone out. Assistant tokens are left alone: they can't sign in, and are listed in Settings.
- **Not done:** suggesting passkeys in the email field (autofill), and telling the device to forget a removed passkey.

## 2026-12-22: Spam checks on publish

README §9. The rules are pure functions in `apps/api/src/spam.ts`, run on the publish route (the only way a draft reaches the web; Undo goes through it too). A refusal is a typed `PublishRefused` (422) whose message the writer shows as it is. Nothing is changed or removed from the draft, and what's already live stays live.

- **New account:** younger than `NEW_ACCOUNT_DAYS` = 14. Two weeks is longer than a spam run can usefully wait, and short enough that a real writer stops noticing. Admins (`ADMIN_EMAILS`, so owners too) skip every check.
- **Volume:** 5 first-time publishes in any 24 hours (`NEW_ACCOUNT_POSTS_PER_DAY`). Updating or republishing a post doesn't count. Each one is noted in its own log (migration 8), inside the store's lock, so parallel requests can't slip past, and deleting the post doesn't give the slot back. Entries older than a day are dropped at the writer's next publish; deleting the account erases them.
- **Outbound links:** 5 per post (`NEW_ACCOUNT_MAX_LINKS`). Counted in the published versions only: link marks (alt phrases and list items included), outside image addresses, and `http(s)://` or `www.` addresses written as text, title included. Links to the writer's own blog and relative links don't count; which host that is comes from `BLOG_DOMAIN` / `PUBLIC_URL`, never from request headers.
- **Link density (new accounts):** more than 2 links need 20 words each. Chinese, Japanese and Thai characters count as a word each.
- **Listed domains:** `BLOCKED_DOMAINS` (IP-logging services) is refused for everyone but admins, in posts and in blog and series titles and descriptions, linked or written out. `SHORTENER_DOMAINS` is refused as a link for new accounts only. The lists are short on purpose: a wrong entry blocks honest writers, so grow them from real reports.
- **Blog and series text** is rendered as plain text, never as a link, so only the domain lists apply to it.
- **Left out:** the log goes with the account, so deleting it and joining again starts a fresh count (keeping anything about a deleted account is a privacy choice for the owner). No outside reputation service or downloaded blocklist (a dependency and a privacy question), no env vars to tune, no automatic flag to the admin queue, and nothing re-checks posts that were published before this.

## 2026-12-22: AI writing help and account email

Owner took the recommendations in [`adr/0001`](adr/0001-ai-writing-help.md) to [`adr/0003`](adr/0003-email.md). Nothing is built yet.

- **Reader first.** The first AI feature is Editor's read (notes, no replacement text), then wording suggestions, then fixes. The order of the rest is in ADR 0001.
- **Suggestions wait in a sheet.** Only the ones the writer keeps become `ai` versions. This replaces README §2.4's "results are always added as variants"; they are still never applied silently.
- **Voice from published posts** is a separate setting, off at first.
- **Claude**, behind our own `Ai` service, with the models in ADR 0002. 30 days of provider-side retention is accepted, and the Privacy page must say so before this ships.
- **Postmark** sends account email.
- **Still open:** free AI quota, monthly spending ceiling, the new env vars, price, and the sending domain.

## 2026-12-22: Keeping blocks the editor can't edit

The editor turned an `image` block into a paragraph and dropped its `attrs`, so opening a post with one destroyed it. This is step 1 of [`adr/0004`](adr/0004-images.md) only; the rest of that ADR is still a proposal.

- **A kept block** (`keptBlock`, `packages/editor/src/kept-block.ts`) holds the whole block and writes it back as it came. It is used for `image` and for any type the editor doesn't know. It shows as a plain placeholder with the caption or description; the picture isn't loaded and nothing on it can be edited.
- **Unknown attrs** on text blocks and dividers go back unchanged too. Changing a block's type drops only `level` and `ordered`.
- **Removing one takes two presses.** Backspace or Delete beside it selects it; the second removes it, and Undo brings it back. Selecting text across it and deleting removes it, like a divider. Typing, pasting or Enter while it is selected writes next to it instead of replacing it.
- **Cut and paste moves it**, carried on the clipboard as data. Clipboard data without a block's shape is ignored.
- A post that is only an image is no longer deleted as empty on leaving it, and Markdown export writes `![alt](src)` before the caption.
- **Left out:** showing the picture, editing captions, picking between caption versions (a conflict on one stays flagged), and any way to add an image. _Superseded: all built, see Images._ A caret can't be put after an image that ends a post by tapping; select it and type. The HTML export and public pages are unchanged: they draw an image only from `attrs.src`. _Superseded for public pages: see Images._
- **Before images ship**, phones must have this version (ADR 0004, "Order matters").

## 2026-12-22: Postmark mailer (email step 1)

[`adr/0003`](adr/0003-email.md) step 1: sign-in and set/reset-password links go through Postmark when `POSTMARK_TOKEN` and `MAIL_FROM` are set. Settings and behaviour are in [`deploying.md`](deploying.md). The env var names are the ADR's and need the owner's approval.

- **`fetch`, no library.** Plain text plus simple HTML, no images, link and open tracking off.
- **Sends aren't awaited.** Only addresses that may sign in are mailed, so waiting for Postmark would give them away by response time, and a failure can't change the answer. The cost: no retry, and a send in flight when the server stops is lost.
- **Startup test-send** to Postmark's discard address, which checks the token and the sender without mailing a person. A refused token or sender stops the server; an outage, rate limit or pending account only logs, so a Postmark outage can't stop the app (passkeys, passwords and Google/Apple still work).
- **Failures are counted in memory** and reported in the log line only. Showing admins, and telling people on the sign-in page that email is failing, are left for later, as are invitations, account notices and the bounce webhook. _Superseded: all built, see Invitations, account notices and bounces._
- Failure logs carry Postmark's status and error code, never its message, the link or the recipient.

## 2026-12-22: AI gateway and Editor's read

Step 1 of [`adr/0002`](adr/0002-ai-gateway.md) and the first feature of [`adr/0001`](adr/0001-ai-writing-help.md). `POST /api/ai/read` returns up to five notes; it never writes a post.

- **`Ai` in `apps/api`**, not `packages/ai`: Claude through `@anthropic-ai/sdk` (a new dependency of the API only), a fake, or off. `claude-opus-5-6`, effort medium, structured output checked against the same Effect Schema that describes it. `stop_reason` is read first; only `end_turn` is read further.
- **Placeholders, not choices:** 5 reads a month (2 for accounts under 14 days) and $5 a month for the server (`AI_READS_PER_MONTH`, `AI_NEW_ACCOUNT_READS_PER_MONTH`, `AI_MONTHLY_BUDGET_USD`). The owner has not chosen them.
- **The ledger** is one row per request (cost in micro-dollars, whether it counts) in `ai_calls`. A request reserves its worst case before calling, under one lock, so parallel requests pass neither the quota nor the ceiling. Deleting an account removes its id from the rows and keeps the cost; a new account on the same email starts a fresh quota, and the ceiling is what bounds that.
- **What counts:** an answered read, and one the writer cancelled (it may be billed). A provider failure, refusal or unusable answer gives the read back; refusals and unusable answers still count toward the ceiling, and 20 tries an hour per account bound them.
- **Notes are checked in code:** the block exists, the quote is in it word for word, and a note holding a passage of four or more quoted words that aren't in the post is dropped as suggested wording. If the model sent notes and none survive, that is a failure, not "nothing to flag".
- **Permission** is asked once and kept on the server, which refuses the read without it. Switching AI off takes it back.
- **Time:** this path alone gets 170 s on the server and 180 s in the app, with two attempts of at most 75 s at the provider. The app's AI call doesn't take one of its four request slots. A client that disconnects now cancels the call (the security middleware had to be made interruptible for this path).
- **Device:** notes are in `localStorage` under the account's prefix, removed with the post or at sign-out. They aren't synced or exported.
- **Left out:** streaming; our own answer cache and prompt caching (_prompt caching: see Wording suggestions_); a server-side refusal fallback to another model (a refusal says the AI wouldn't help, as the ADR has it); measuring real posts, since no paid call was made, so ADR 0002's cost tables are still estimates.

## 2026-12-22: Unknown hosts and feed ids

Step 1 of [`adr/0005`](adr/0005-custom-domains.md) only: the owner asked for it to be built now. No custom domains: the rest of that ADR is still a proposal. The rules people running a server need are in [`deploying.md`](deploying.md#which-addresses-answer).

- **A host that isn't ours gets a plain 404** (`no-store`), for every path and method: not the app, the API, `/mcp` or `/@handle`. Ours are `PUBLIC_URL`'s host and blog subdomains. Before, anyone's domain pointed at the server showed the writer app. `BLOG_DOMAIN` itself and names under it that can't be blogs (`www`) are now 404s too, unless `PUBLIC_URL` names them.
- **Only when `PUBLIC_URL` is set.** Without it the server can't know its own address, so nothing changes, `BLOG_DOMAIN` or not. No new setting.
- **Hosts only a private network can use still get the app** (loopback, private, link-local and carrier-grade NAT addresses, single-label names, `.local`, `.localhost`, `.internal`, `.home.arpa`). Phones on a LAN, container health checks and proxies that send their upstream's name depend on them, and no public domain can arrive under one. A public IP address is a 404.
- **`/healthz` answers on any host** but a blog's, because hosting providers probe with a name of their own.
- **Forwarded host:** `X-Forwarded-Host` already chose the blog, whoever sent it. It is read the same way for this, and trusted for nothing new. Forging it only shows someone the app they could open anyway. An empty one now counts as missing.
- **The cost:** a second public address for the app (the host's own `*.up.railway.app`, `www.`) stops working once `PUBLIC_URL` names another, and a wrong `PUBLIC_URL` turns everyone away. The server logs the host it expects at startup.
- **Feed ids are `pocketpress:post:<post id>`**, marked `isPermaLink="false"`, instead of the post's address. They survive a new handle, slug or domain, and unpublishing and publishing again. `<link>` is still the current address. Post ids become public this way; knowing one gives no access, since every store call checks the owner.
- **Feed readers show the posts in each feed (up to 20) once more** after this ships. The ADR accepts one repeat now rather than one per writer when domains arrive.

## 2026-12-22: Invitations, account notices and bounces (email steps 2 and 3)

The rest of [`adr/0003`](adr/0003-email.md). Setup and behaviour are in [`deploying.md`](deploying.md). `POSTMARK_WEBHOOK_SECRET` is a new env var and needs the owner's approval.

- **Only a new invite is mailed.** Renewing one isn't, so invites from before email existed are never sent. Nor is one that wouldn't let the person in (sign-ups closed, not on the allowlist). The email has the app's address and no token, and doesn't name the admin who sent it. The Invites screen says whether it was mailed.
- **Notices:** a passkey was added, a new password on an existing account, and the owner opened the account (sent when the view starts, not after, so closing the tab can't skip it). They name no passkey, since whoever added it chose the name.
- **The sign-in page's "email is failing" comes from test messages only**, to Postmark's discard address. Using real sends would leak: during an outage, asking for a link and seeing the notice appear would mean that address has an account. The check is triggered by any link request, whoever it is for, at most every 15 minutes (2 while failing). The cost is some allowance, and up to 15 minutes before an outage shows.
- **Admins see the real count** for the last hour, in `GET /api/admin/access`. Refusals about one address (Postmark 300 and 406) are left out of it.
- **Webhook** at `POST /api/webhooks/postmark`, outside the typed contract like `/report`, since the writer never calls it. Postmark signs nothing, so it is Basic auth with a secret of at least 32 characters, compared as hashes in constant time. Refused calls (20 a minute per client) are counted apart from real ones (600 a minute), so a flood can't turn Postmark away. 32 KB body limit.
- **What stops mail:** `HardBounce`, `BadEmailAddress`, any other bounce Postmark deactivated the address for (except by hand in its own screens), and complaints; `outbound` stream only. Kept in `mail_blocks` by address, because invited people have no account yet. It is in the account's download and goes with the account.
- **Asking for a link clears a bounce**, here and at Postmark, which would otherwise drop the message. Anyone can type an address, so this can send to a dead one again; the link limits bound it. A complaint is never cleared.
- **Privacy page** names Postmark, its 45-day retention and the bounce note. Still a draft.
- **Left out:** retrying failed sends, listing stopped addresses for admins, and clearing the note for an invited address that never joins.

## 2026-12-22: OAuth for assistants

Steps 1 and 2 of [`adr/0009`](adr/0009-mcp-oauth.md): an app can connect to `/mcp` by asking the writer on a page instead of with a copied token. Built from the MCP authorization specification of 2026-07-28, OAuth 2.1 draft 18, the Client ID Metadata Document (CIMD) draft 03, and RFCs 8252, 8414, 8707, 9207, 9700 and 9728. **Step 3 isn't done: no real assistant has been tried, so nothing here says that one works.**

- **Same powers as a `ppat_` token, or fewer.** Scopes are `read` and `suggest`; the writer may allow only `read`. It is checked before MCP runs (403, `insufficient_scope`) and again in each tool that adds something. Rate limit, AI switch, account deletion and god mode's read-only rule are shared with tokens, and existing tokens are unchanged.
- **Stored** in `oauth_codes` and `oauth_connections` (one migration), hashes only, inside the Accounts store so a connection ends with its account. Each holds one access token (1 h) and one refresh token (30 days unused).
- **Refresh reuse** is caught without keeping old tokens: half of a refresh token stays the same for a connection's life, so a right first half with a wrong second half is an old one, and the connection ends. An app that loses our answer and retries must connect again. That is the cost of being strict.
- **A code** lasts a minute and works once. A correct request with a used code ends the connection it made; one with the wrong verifier changes nothing, so someone who only saw the code can't break it.
- **The consent form is signed** with the writer's own session token over exactly what the page showed. Nothing is stored before Allow, and another site can't answer for them. The page has no script, can't be framed, isn't cached or compressed, and leads with the app's web address; its name is labelled as its own claim. No logos.
- **Sign-in comes before fetching**, so a stranger can't make the server open addresses. The app keeps the request for half an hour while someone signs in.
- **Fetching an app's description:** `https`, port 443 and a real host name only. DNS is asked once, every answer must be public, and the connection goes to those answers. No redirects, 5 KB, 5 seconds, three at a time, 20 per account and 300 in all per 15 minutes. Cached from a minute to an hour.
- **Off unless `PUBLIC_URL` is `https`** (or local, or test mode), so a forged `Host` header can't name the server.

**Where the ADR and the specifications differ,** we follow the specifications:

- *"Exact redirect addresses":* exact, except the port of an app on the writer's own device (`localhost`, `127.0.0.1`, `[::1]`). OAuth 2.1 and RFC 8252 require accepting any port there. Private schemes such as `app://` are refused, because MCP allows only `https` and `localhost`.
- *Refresh tokens* go only to apps whose description lists that grant, as CIMD asks.
- *Errors* aren't sent back by an automatic redirect once the address is known, as plain OAuth would, but offered as a link: RFC 9700 warns that an app nobody vetted turns that redirect into an open one. Cancel does redirect, since the writer pressed it.
- *Protocol version:* `effect/ai` has 2026-07-28, but we still offer 2025-11-25 and older. That version has no sessions, so it is its own change.

**Left out:** dynamic registration (deprecated), `private_key_jwt`, a revocation endpoint (Disconnect does it), CORS (`/mcp` refuses browsers anyway), re-reading an app's description on refresh, and telling the writer by email that an app was connected.

## 2026-12-22: Markdown import

Step 1 of [`adr/0011`](adr/0011-markdown-import.md): `.md` files, a zip of them, or our own export, from the account screen. The code is in `apps/writer/src/import/`, loaded when asked for, and works offline.

- **New drafts only.** Every post gets new ids and one `human` version per block. All of an import goes into the device's store in one transaction, then syncs like any other post. Nothing is published and no existing post is written to.
- **Twice:** a post in our own zip whose id is still on this device is skipped and named, even if either copy was edited since. Anything else makes a second copy, including our zip imported again after its posts were deleted (they come back under new ids) and a single `.md` taken out of the zip (nothing in it says which post it was).
- **Our own parser, no library.** It covers the subset the blocks can hold, and every step is linear in the file's length, because files are untrusted. HTML is never parsed as HTML: `<strong>`, `<em>`, `<b>`, `<i>`, `<code>`, `<a href>` and `<br>` become marks and line breaks, and all other tags stay visible text.
- **Kept as the text it was, and listed for the writer:** tables, code blocks (fences included), other HTML, footnotes, nested lists and lists that don't start at 1, quotes holding more than text, pictures inside a line, crossed-out words, unused link addresses, and links without a full web address (`post.md`, `javascript:`). `/path` and `#part` links stay links, as in the editor, and are listed.
- **Pictures on their own line** become image blocks at their outside address. Relative ones stay text. Nothing is copied in until ADR 0004.
- **Reported, not kept:** front matter other than `title`, `tags` and `date`; tags past the limit; a link's hover text; the non-Markdown files in someone else's zip. `date` only puts the imported posts in order: a post has nowhere to keep its original date.
- **Titles** come from front matter, else the first `#`, else the file's name. Past 300 characters the title is cut and the whole of it becomes the first paragraph.
- **Limits, checked before anything is added:** 2 MB a file, 64 MB of Markdown an import, 20,000 files in a zip, and the account's 2,000 posts and 64 MB (counted from this device's copy). A post over 2,000 blocks or 4 MB is refused by name; a paragraph too long for one block is split. A zip is read through its directory, only its `.md` files are unpacked, and each stops at the size it declared. ZIP64, passwords and odd compression are refused with a reason. Paths are only used as names.
- **Encodings:** UTF-8 and UTF-16. Other text is read as Windows-1252 and flagged.
- **The sync engine paces itself.** After 50 posts in one sync it sends one every 150 ms (400 a minute; the server allows 600), oldest first. The post being written goes ahead of the queue, and a "slow down" answer ends the sync instead of being repeated for every post left.

**What our own export doesn't bring back** (`apps/writer/test/import.test.ts` exports an account, imports it, exports again and compares the Markdown files, which come out identical): versions other than the one in use, the options of a tapped phrase, post ids, dates and addresses, being published, series, the blog and its theme, inbox notes, empty blocks and spaces at the ends of lines, a picture's caption as a caption (it becomes a paragraph), heading levels past 3, and posts exported as damaged. **Export Markdown** (every post in one file) imports as one post; use the zip.

**Left out:** the JSON export, an undo for a whole import, opening a post from the report, and lifting the new-account publishing limit for someone who moves a blog (the ADR's last trap; it needs an admin control).

**Size:** about 11.4 kB of gzipped JS, 10.6 kB of it in a file fetched on demand. That goes past the total-JS budget in `perf/baseline.json`, which was not changed: accepting it is the owner's call.

## 2026-12-22: Wording suggestions

Step 2 of [`adr/0001`](adr/0001-ai-writing-help.md), with `POST /api/ai/suggest` and prompt caching from [`adr/0002`](adr/0002-ai-gateway.md). Versions, then "Suggest wording", asks for up to three other ways to say a paragraph or list, with an optional few words from the writer. The server never writes the post.

- **They wait in the sheet.** Keep adds one as an `ai` version, not in use; Use also switches to it. The rest go when the sheet closes, and closing it cancels a request still running.
- **A full block asks the writer** which version to drop. The ADR says a full block "starts asking", and an assistant is refused at the cap too. The sync rule's eviction (oldest unused AI version first) is for the writer's own incoming text and isn't used here: an AI version may have been edited by the writer, so dropping one silently could lose their words. The text in use can't be the one dropped.
- **Late suggestions are flagged, not dropped.** The text that was sent is compared with the text in use, not `rev`, which also moves when a version is added. If it differs, the sheet says so and a kept one is saved `stale`.
- **Mode is `rephrase`**, one of the existing nine: an unknown mode would make older apps unable to read the post.
- **Fact checks in code.** A suggestion is dropped if it adds a number, name, link or quotation that isn't in the passage or in the writer's own request, or if it brings Markdown, extra line breaks, a different number of list items (unless the writer typed a request) or text over three times as long. Near-identical suggestions count as one. If none survive, that is a failure and the request is given back.
- **What the checks can't see:** an invented name that opens a sentence and appears nowhere else in the post, names in German or in scripts without capitals, number words in languages other than English, and facts that were removed or swapped round.
- **Links and formatting** go back on the same words where those appear exactly once. Otherwise the suggestion says what it loses, before it's kept.
- **Paragraphs and lists only.** A quote block is usually someone else's words, and titles are a later step.
- **One allowance.** Suggestions and reads share the quota, the hourly tries, the two-at-once limit and the ceiling, so there are no new settings. The account download's `readsThisMonth` counts both. Permission given for Editor's read covers suggestions: the same post text goes to the same company.
- **Prompt caching:** instructions and post first, marked for five minutes, the chosen block and request after. It isn't used for Editor's read, since a post is rarely read twice unchanged within five minutes and a cache write costs a quarter more.
- **Low effort**, as the ADR starts with. No paid call was made, so quality, cost and cache hits with the real model are unmeasured, and the blind test the ADR wants before shipping hasn't been run.
- **Left out:** our own day-long answer cache, counting which suggestions are kept, voice matching, phrases, titles, `/api/ai/fix` (_built: see Fix mistakes_).

## 2026-12-22: Fix mistakes

Step 3 of [`adr/0001`](adr/0001-ai-writing-help.md), with `POST /api/ai/fix` from [`adr/0002`](adr/0002-ai-gateway.md). Versions, then "Fix mistakes", checks one paragraph, heading or list for spelling, grammar and punctuation. The server never writes the post.

- **A list of small replacements**, never a rewritten passage. The model answers with `find`, `replace` and `why`; `placeFixes` in `packages/schema` accepts or drops each one. The server runs it on the text sent, and the device runs it again on the text it has now.
- **A fix is dropped** if its words aren't in the text exactly once; changes more than three words; touches a link, code or quotation, or adds or removes a quotation mark; changes a number; adds, removes or joins a line; or drops or adds a "not" (English only). If the model sent changes and none pass, that is a failure and the request is given back.
- **One version for all of them**, added beside the writer's (`ai`, mode `grammar`). Keep leaves the text in use alone; Use switches to it. Each fix is listed with its reason and marked in the text. There is no accepting one fix and not another: edit the version, or don't use it.
- **A late answer is re-fitted, not applied to old text.** If the block changed, the fixes that still fit the new text are offered, the sheet says so, and the version is saved `stale`. So "Use" can't take away what was typed meanwhile.
- **Formatting stays.** Fixes are made inside the writer's own runs, so bold, italic, links and tapped alternatives survive. One that runs from one kind of formatting into another is left out.
- **A full block asks** which version to drop, as for suggestions. Nothing is evicted for the AI.
- **Only the one block's text is sent**, not the title or the rest of the post, so it costs less and there is nothing to cache. Permission and allowance are the same as for reads and suggestions.
- **Not offered for quote blocks**, which are usually someone else's words.
- **What the checks can't see:** a swap of one short word for another that changes the meaning ("big" to "huge"), a respelled name, a quotation in straight single quotes, code that isn't marked as code, and negation outside English. The writer sees every change before it is used.
- **Low effort.** No paid call was made, so how well the real model proofreads, and what it costs, are unmeasured, and the blind test the ADR wants before shipping hasn't been run.
- **Size:** `packages/schema` is marked `sideEffects: false`, so the rules ship with the editor and not in the first load (which grows about 0.1 kB; the editor about 2.3 kB, gzipped).
- **Left out:** fixing a whole post at once, picking fixes one by one, and counting which are kept.

## 2026-12-22: Email subscribers, step 1

**The owner accepted [ADR 0006](adr/0006-email-subscribers.md)'s recommendations:** anyone can collect addresses and export them, sending will be paid, and newsletters will go through a separate Postmark broadcast stream. The postal address each newsletter must carry is **not decided**; it only matters for sending. Step 1 is built: the form, confirmation, the list, export and unsubscribe. Nothing is sent to subscribers yet.

Chosen while building, for the owner to change if wrong:

- **The form is at the end of every post**, on every blog, with no setting to turn it off. It says "Join the email list" and promises no posts, since none are sent yet. Without an email service there is no form and the address answers 404, because nothing could be confirmed; test mode shows none.
- **A plain form post to the blog itself** (`/subscribe` on a subdomain, else `/@handle/subscribe`). Only pages with the form have `form-action 'self'`; the rest keep `'none'`. A post from another site's page is refused.
- **Confirmation goes through the account mailer**, on the `outbound` stream. It names the blog by its address only: anyone can have it sent to anyone, so none of the writer's words are in it. A reader who reports it as spam also stops account notices to that address, and Postmark stops sign-in links to it until its support lifts the block. A separate stream would avoid that and needs a setting; not done.
- **Limits** (`SUBSCRIBE_LIMITS`): 5 per client, 30 per blog and 100 for the server in 15 minutes, 1,000 a day for the server; one email per address per blog in 15 minutes, three per address a day across blogs. Past an address's own limit the answer is the same and nothing is sent. They are constants, kept in each server's memory. The daily ceiling also bounds what a flood can cost at Postmark.
- **The answer never depends on the list.** New, waiting and subscribed addresses get the same page, and saving and mailing happen after it.
- **Links open a page with a button**, because mail scanners open links. `POST /unsubscribe` also works with no page at all, ready for the one-click header when sending is built.
- **What's kept:** unconfirmed addresses for 7 days, never shown to the writer. Unsubscribed ones stay, marked, so the writer's export says so; the reader can delete the address altogether. Up to 10,000 addresses a blog. Addresses that bounced or complained aren't saved.
- **The unsubscribe token is stored as it is**, unlike every other token: each email sent later has to carry it, and all it can do is take that address off. The confirmation token is stored hashed.
- **Addresses must be plain ASCII** and start with a letter, digit or underscore, so one can't be two recipients or a spreadsheet formula. This turns away some valid but rare addresses.
- **With the account:** the download has the writer's confirmed list, the count waiting, and the lists the account's own address is on. Deleting erases the writer's list and takes that address off other blogs' lists. The zip export has `subscribers.csv` when the server can be reached, and says so when it can't.
- **Left out:** a writer removing one address, import, the plan check, and everything in the ADR's steps 2 and 3.

## 2026-12-22: Accent colour, the free theme tweak

[`adr/0012`](adr/0012-custom-themes.md). **Owner's call:** accent colour is free, the other tweaks are paid. There is no paid plan, so only the accent is built: no other tweaks, no custom CSS.

- **Stored** as `tweaks: { accent }` in the blog's settings (no migration). Only `#rrggbb` is accepted, the renderer checks it again, and unknown tweaks are dropped. A save without `tweaks` keeps them, so an app from before this can't wipe the colour; `{}` clears it.
- **Readability:** one colour serves light and dark themes, so each theme darkens or lightens it until it reads at 4.5:1 on its page background. The writer's choice is what's stored, and the Blog screen says which themes use another shade. The faint tint behind `code` isn't measured: by that measure Paper's own orange would fail.
- **The accent follows the blog**, including posts with their own theme. **This differs from the ADR**, which froze tweaks into the revision of such a post: with one blog-wide colour, those posts would keep the old one after a change, and the publish sheet would say "Up to date", so the writer couldn't bring them up to date. Revisit when background colour or fonts arrive, which do depend on the theme.
- **Caching:** the CSP hash is made from the page's own stylesheet each time it is rendered, and only the three built-in stylesheets are kept in memory. Saving the blog already discards its cached pages.
- **Preview and export** use the same renderer call as the public pages. An export's `theme/` has the shade in use, and `tokens.json` and the manifest have the colour chosen.
- **Dark or light** (`color-scheme`) now comes from the background colour, not from the id `night`.

## 2026-12-22: Reader counts
The owner accepted [ADR 0013](adr/0013-analytics.md)'s recommendation: **yes, but small and on its own screen, never on the posts list.** The screen is behind "Reader counts" on the Blog screen.

Choices made while building, where the ADR left room or building differed:
- **Only post pages count.** Home, tag and series pages, the feed, the sitemap, missing pages and HEAD requests don't. A `304` does: it's a returning browser. Prefetches (`Sec-Purpose`) don't.
- **Bots:** a browser's `User-Agent` must start `Mozilla/` and not name a known kind of bot. Libraries, command-line tools and most feed readers fall out without a long list.
- **Source:** the `Referer`'s host without `www.`, only for http(s) and only a public name. IP addresses, private hosts and the blog itself count as "direct or unknown". The blocked-domain list counts as "other". It's a short list of trackers, so it won't stop referrer spam; names are plain text, and only the writer sees them.
- **20 named sites a post a day are the first 20, not the biggest 20.** Keeping the true top 20 would mean tracking every name a stranger makes up. Later ones count as "other".
- **Write load and storage:** a view only touches memory. Totals are written once a minute and on shutdown, at most 10,000 entries waiting (new ones beyond that are dropped). The screen includes what's waiting, so no setting is needed to see it sooner.
- **Kept 90 days, screen shows 30**, days in UTC. The ADR didn't say; without a limit the table only grows. The data download has all 90, in exact numbers; the screen rounds over 1,000.
- **Counts go with the post** (not on unpublish) **and with the account.**
- **The writer's own visits count**, and the screen says so.
- **Edge caching:** we took the ADR's first option, count what reaches the server. There's no edge yet. Reading the edge's logs comes with [ADR 0005](adr/0005-custom-domains.md).
- **Left out:** visitors, places, devices, time on page, charts, an off switch.
- **Still to confirm:** that nothing here needs a reader's consent, when the Privacy page is reviewed ([legal.md](legal.md)).

## 2026-12-22: Images

Steps 2 and 3 of [`adr/0004`](adr/0004-images.md). **The owner accepted its recommendations:** Cloudflare R2, and 1 GB per free account, 10 GB paid. There is no paid plan yet, so everyone gets 1 GB. There is no R2 account yet either: nothing has run against real R2. Settings are in [`deploying.md`](deploying.md#pictures).

Choices made while building:

- **Without R2 settings:** test mode keeps files in memory; with a database pictures are off and the app says so. Settings are all or none.
- **The phone makes both sizes** (2,000 px and 1,000 px), not the server, which would need an image library. Re-encoding drops EXIF, location included.
- **Resizing is on the main thread, one picture at a time**, not in a worker as the ADR suggests. A worker is the thing to add if real phones stutter or crash.
- **The image id is the object's name**, so a page's addresses need no database lookup. Uploads are signed for one type and length, for 10 minutes. Within that time the same address can be used again for a different file of the same type and size.
- **Upload queue:** its own IndexedDB (`pocketpress-images:<account>`), one upload at a time, apart from the sync engine so text never waits. A refused picture is offered again after 30 minutes.
- **The editor still holds an image as a kept block.** Its description and caption, with caption versions, are edited in a sheet.
- **Publishing is refused** while an image is still uploading, is over 50 in a post, or isn't the writer's own. A post that is only a picture can be published.
- **Limits:** 5 MB a file, 50 a post, 1 GB and 10,000 images an account. A reserved upload counts before it arrives. Accounts under 14 days get 100 MB and a quarter of the upload rate (the ADR said "less" without numbers).
- **Blog CSP:** `img-src` is this server and the image host. Any `https:` only on a post that has an outside image.
- **Deleting an account** deletes its files, then the records.

**Left out (ADR step 4), so for now:**

- Nothing cleans up. Removed, unpublished and deleted-post pictures, and uploads that never finished, stay in storage and keep counting against the quota. A phone keeps its local records too.
- The export zip, the account download and Markdown/HTML export don't contain uploaded pictures, only their captions.
- No paste or drag of pictures on desktop.

## 2026-12-22: The slash menu fits the space it has

With a phone's keyboard up, the `/` menu opened upward past the top of the screen, so its first commands couldn't be reached. It now opens on the side of the caret that holds it, takes two columns when one doesn't fit, and scrolls when neither does.

It may cover the top bar while open. Staying below the bar would leave about two rows on an iPhone, and the menu closes as soon as a command is picked or the `/` is deleted.

## 2026-12-22: Move block buttons replace Undo and Redo in the toolbar

The owner asked for block up and down buttons in place of Undo and Redo. The toolbar has no room for all four. Undo is still the keyboard shortcut, and on a phone the system's own gesture (shake, or a three-finger swipe on iOS), which hasn't been tried on a device.

The neighbouring block is what moves in the document, so the caret's block isn't rebuilt under an open keyboard.

## 2026-12-22: Choosing how versions are marked

The owner disliked the margin dots and pill as the default mark, liked four alternatives, and picked a count after the text. Settings now offers that (the default), an edge line, segments under the block, or nothing. It's kept per device, like haptics. The margin dots are no longer offered, which replaces that part of _Quieter versions_.

_Superseded by "The version arrows move into the count":_ In every mark but "nothing", the pill still shows under the block the caret is in. "Nothing" keeps it for a conflict only. The count is drawn by CSS, so typing never has to move an element, and it opens the versions only when the caret is in another block.

## 2026-12-24: The block picker fits the space it has

The toolbar's block picker ran off the top of a small phone with the keyboard up. It now does what the slash menu does (two columns, then scrolling), through the same `fitColumns`, and may likewise cover the top bar while open.

In two columns the picker drops its Markdown hints (`##`, `>`): at 320px there isn't room for them beside the labels.

## 2026-12-24: The version arrows move into the count

The owner approved it. The pill under a block is gone, with the 38px of padding it needed. A control sits at the right edge of the text's last line: `2/3` at rest, `‹ › 2/3` while the caret is in the block or the mouse is over it. They are real buttons with 36px targets.

- **Room:** an invisible `::after` after the last word holds space for the arrows and the label, at rest too, so focusing moves nothing. It has no word joiner: it may wrap onto a line of its own, which is better than words jumping between lines while being typed. So a block whose last line is nearly full is one line taller. An empty last line gets no reserve.
- **Marks:** the edge line and segments show the same control while active; "nothing" shows none and reserves nothing, except for a conflict.
- **Labels:** `2/3`, `AI 2/3` (violet), `Stale 2/3`, `Pick one`. The AI mode ("punchier") is in the versions sheet and the button's accessible name, and a status line reads out each switch. Tapping the label opens the sheet.
- **Conflicts:** swiping and Mod+Alt+arrows now only browse. The flag stays until the writer picks a version in the sheet (or deletes all but one). Before, a stray swipe could settle it.
- **Keyboard:** tapping the control doesn't blur the editor. An open IME composition is committed before any switch, by blurring and refocusing (ProseMirror has no public call for it).
- **Swipes** may start on the control, which fades while swiping.

## 2026-12-24: Options on the publish sheet

The owner approved folding a post's theme and series into one "Options" row. On a small phone the Publish button covered the theme names.

- The row is closed each time the sheet opens. It says what will be published: the theme (marked "blog's" when the post follows the blog) and the series. A series name typed but not added is named there too, so folding can't hide that it won't be used. Errors, Publish and Unpublish sit outside the row.
- Publish is no longer sticky. It has its own place under the scrolling part, so it never covers anything, and this sheet may take 90% of the height instead of 75%.
- Nothing slides open: the panel fades in, and the sheet is simply taller. With reduced motion it just appears.
- The theme row starts at the chosen card, with the sheet's 16px margin on both sides.

The series list on the Blog screen is unchanged.

## 2026-12-24: Dark mode follows the phone

The owner approved "add dark mode that follows the phone's setting".

- The writer follows `prefers-color-scheme`. There is no in-app switch and no stored choice, so there's nothing to sync and nothing to find in Settings.
- Previews and theme cards show the blog's own theme at full brightness: they are what readers will see. Public blog pages are unchanged.
- Colours are tokens on `:root` in `app.css`, redefined once under one media query. **New styles use the tokens, not raw colours.** `--pp-accent` is for accent-coloured text and lines and lightens in the dark; `--accent-fill` is for filled buttons with white text and stays the same.
- The web app manifest is unchanged, so an installed app's launch screen is still light.

Left out: the light theme's own faint text (placeholders, for one) is below 4.5:1 and is left as it was, for a follow-up. _Superseded: see Light mode text meets 4.5:1._

## 2026-12-24: Rewrites are shown as plain text in the versions sheet

Marked changes are unreadable when a version is a rewrite. A version is now marked by default only if it shares at least 60% of its words with the active one (twice the words in common over the words in both). Below that it shows as plain text. 60% keeps small fixes marked, and the sample post's reworded sentence, at 54%, is already hard to read.

"Show changes" is still one button for the whole list. It reads "Show changes" while any version is plain, and pressing it marks them all; then "Hide changes" clears them all. Wording suggestions are unchanged: plain until asked.

## 2026-12-24: The incoming version slides in beside the text, not over it

The card peeking in during a swipe started 82% of the block's width away, so it ran over the lines still on screen. It now starts a full width plus 8px away, moves with them, and on release glides in from where it was. The commit and cancel thresholds are unchanged.

It is labelled with the count it will have (`2/2`, `AI 3/3`, `Stale 2/3`) in place of the old tag ("Mine 2", "AI · tighten"). The label sits beside the first line, on the edge that comes into view first: a line of its own cut the text off in a one-line block. A taller version is clipped at the block's height, so nothing below moves.

## 2026-12-24: A new post takes the keyboard inside the tap

"+ New post" opens with the title focused. iOS only raises the keyboard for a focus made during the tap, and the editor appears later (the post is stored first, and its code may still be loading). So the tap focuses an unseen textarea (`titleFocus.ts`) and the title takes over from it, keeping anything typed in between.

- **Why not create and render the editor inside the tap:** it needs a second, synchronous path for making and loading posts, and still fails when the editor's code hasn't arrived.
- **No slide for a new post:** the keyboard is rising, so the screen changes at once, as it already does whenever the keyboard is moving.
- **Only "+ New post".** Existing posts, back and forward, and posts started from inbox fragments (there to be read first) leave the keyboard down.

## 2026-12-24: Alt opens its field, and marks nothing until there is an alternative

Alt used to mark the selection and stop, with the underline hidden under the selection, so it seemed to do nothing. Now it opens the phrase popover with its field focused in the same tap, which keeps the phone keyboard up. The phrase stays highlighted and the caret goes after it.

The mark is made only when an alternative is added, in one step, so one undo returns plain text. Closing with ×, Escape or an empty "done" leaves the post untouched: nothing to sync, no dotted phrase with no choices. Words typed but not added are dropped by × and Escape, which are deliberate, and kept as an unchosen alternative when the writer taps elsewhere. Alt on a selection that touches an existing phrase opens that phrase, where it used to replace its mark and lose its alternatives.

## 2026-12-24: A published post's one action is passing the link on

Publishing ended flat: a long raw address and a disabled "Up to date" button in accent orange, with no way to share or copy.

- **One primary action.** It is Publish, Publish changes, or, once readers have the latest, passing the link on. It stays one button throughout, so keyboard focus stays put, and uses `aria-disabled` while busy for the same reason.
- **Share only on a coarse pointer** where the browser can share: a phone's share sheet is the natural way on, and a desktop's is not. Elsewhere it is Copy link. A tap just after publishing is ignored, so a double tap doesn't open the share sheet.
- **The address line is the View link.** One line, long-pressable, with no separate View or second Copy button.
- **No success screen.** The status line says "It's live" or "Your changes are live" for as long as that sheet is open and nothing differs. When only the theme or series differs, it says the new options aren't live yet.

## 2026-12-24: The Undo toast moves to the top while a sheet is open

At the bottom it covered what it had just changed, such as the list of versions. While any sheet is open it now sits at the top, over the dimmed page, and returns to the bottom when the sheet closes, replaying its short entrance there. It is CSS only, so the 6 seconds keep running. A sheet at its full height on a phone with a notch can still have its grip under the toast. As before, Tab stays inside the open sheet, so a keyboard reaches Undo only after closing it.

## 2026-12-24: Light mode text meets 4.5:1

Placeholders, the "Active" tag, the block picker's hints, post tags and code on the Assistants screen or in a quote were under 4.5:1.

- **Fixed in the tokens:** `--muted` and `--faint` are darker, every placeholder uses `--faint` in both themes, and `--ghost` is gone.
- **`--pp-accent` is a shade darker than `--accent-fill`** in light (`#b93c0a`, was the same `#c2410c`), for accent text on its own tint. Filled buttons keep the brand orange. Lightening the tints instead would have meant a change at each use.
- **Passkey "Remove" lost its 75% opacity**, which took the red under 4.5:1.

Left as they were: disabled controls (exempt in WCAG) and the public blog themes.

## 2026-12-24: Enter leaves an empty quote

There was no way to Enter out of a quote, and Markdown shortcuts only work in paragraphs.

- **Enter on an empty quote block turns it into a paragraph**, as an empty list item already does. Same block, same id, caret stays. A quote with text splits as before, and Shift+Enter is unchanged.
- **Blocks with other versions or a conflict leave too.** Only the block's type changes, as with the block picker, so every version and the conflict flag stay. Those versions then show as paragraphs.
- **It is its own undo step**, so undo brings back the empty quote without also taking back the Enter that made it.
- **Enter on Android did nothing, in every block type.** Chrome there splits the text element itself, and the block view ignored the new element, so ProseMirror never turned it into an Enter. The view now reports it.
