# Deploying

PocketPress ships as one container image. The repo holds no hosting config, and no secrets.

## Build and run

```sh
docker build -t pocketpress .
docker run -p 8080:8080 pocketpress
```

The root `Dockerfile` builds the writer app (`apps/writer`) and runs the API (`apps/api`, Node 22). The API serves `/api/*` and the writer's files from the same origin. Point your host's health check at `GET /healthz` (the image also carries a Docker `HEALTHCHECK` on it): it answers 200 `{ok:true}` quickly even under load, and 503 when the database doesn't answer `select 1` within 2 s. The server compresses the app's HTML, scripts and styles (gzip or brotli) itself; it never compresses `/api` JSON. Unknown `/api/*` and `/mcp/*` addresses answer with a JSON 404, not the app.

The writer installs a service worker (`/sw.js`) so it can start without a connection. If you put a CDN in front, let it cache `/assets/*` forever but pass `/`, `/sw.js` and `/manifest.webmanifest` through uncached (the server already sends `no-cache` for them); otherwise phones keep starting an old version. Serve the app over `https`: browsers only run service workers on secure origins (and `localhost`).

## Keeping it up

The server limits what any one client can use, so a flood from one place leaves everyone else working. Tunable with environment variables (defaults in brackets):

- `MAX_CONNECTIONS` (2000): open sockets; more are refused at accept. Idle sockets without a request are closed after 15 s.
- `MAX_IN_FLIGHT` (400): requests being handled at once; more get 503 with `Retry-After`.
- `DB_POOL_MAX` (10): Postgres connections. Keep it under your database's limit divided by the number of instances.
- `DB_CONNECT_TIMEOUT_MS` (4000): how long a request waits for a free connection before getting 503 + `Retry-After`.
- `DB_STATEMENT_TIMEOUT_MS` (20000): the database cancels any statement that runs longer (503).
- `NODE_OPTIONS` (`--max-old-space-size=320` in the Dockerfile): JS heap cap for a ~512 MB container; raise it with the container.

Run it under a supervisor that restarts on exit (Railway: restart policy "On failure"; Docker: `--restart unless-stopped`). The process exits on purpose after an uncaught exception, on running out of heap, and (after 25 s) on a SIGTERM that did not drain. On SIGTERM it stops accepting, lets in-flight requests finish (up to 8 s, then open connections are closed), then closes the pool. A warning line `event loop was blocked` (with `maxMs`) is logged when the loop stalls over 200 ms; `/healthz` reports the last window as `loopMaxMs`.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8080` in the image (`8787` in dev) | Port the server listens on |
| `DATABASE_URL` | unset | Postgres connection string (Neon's works as is). Set: everything is stored in Postgres and the tables are created on startup. Unset: test mode, in memory. See "Postgres" below. |
| `WRITER_DIST` | `apps/writer/dist` | Where the built writer app is. Without it, only the API is served. |
| `PUBLIC_URL` | unset | The address people use, e.g. `https://write.example.com`. Sign-in links point here, and the session cookie is marked `Secure` when it's `https`. Unset: links use the address each request came in on. **Set it** on any deployment. With an email service configured it is required: the server refuses to start without it, because a link built from a forged `Host` header could send someone's sign-in token to another site. Passkeys belong to its host name: with a database they are off until it is set, they need `https`, and changing the host later makes existing passkeys stop working (people can still sign in by link and add new ones). Once it is set, **the app answers at this host only**: see "Which addresses answer" below. |
| `POSTMARK_TOKEN`, `MAIL_FROM` | unset | Turns on real email: the Postmark server's API token and the sender, e.g. `hello@mail.example.com` or `Name <hello@mail.example.com>`. Set both or neither; one alone stops the server at startup. Also needs `PUBLIC_URL`. See "Accounts and email". |
| `POSTMARK_WEBHOOK_SECRET` | unset | Lets Postmark report bounces and spam complaints to `/api/webhooks/postmark`. At least 32 characters; make one with `openssl rand -hex 32`. Shorter stops the server at startup. Unset, or without email configured: the address answers 404. See "Bounces and complaints". **The name needs the owner's approval.** |
| `BLOG_DOMAIN` | unset | Gives every blog its own subdomain: `amy.<BLOG_DOMAIN>`. Needs a wildcard DNS record (`*.<BLOG_DOMAIN>`) and a wildcard certificate pointing at this server. Include a scheme and port to try it locally, e.g. `http://lvh.me:8787`. Unset: blogs are served from this server at `/@<handle>`. See "Blogs" below. |
| `BLOG_CACHE_MB` | `64` | Memory the public-page render cache may use (a budget, estimated). `0` turns the cache off. |
| `BLOG_CACHE_SECONDS` | `5` | Longest a cached public page may be served after a change made on another instance sharing the database (changes made on the same instance show at once). With several instances behind a balancer, set `PUBLIC_URL` too, so odd `Host` headers can't fill the cache with variants. |
| `SIGNUPS` | `invite` with a database, `open` without | Who may create an account: `open` (anyone), `invite` (only people an admin invited) or `closed` (no new accounts). People who already have an account can always sign in. See "Who can sign up". |
| `ADMIN_EMAILS` | unset | Comma-separated emails of the admins. They can always sign in (even when sign-ups are closed) and they send invites. **Set this to your own email** whenever `SIGNUPS` isn't `open`, or nobody can sign up: the server logs a warning if it's empty. |
| `SIGN_IN_ALLOWLIST` | unset (anyone) | Comma-separated emails and `@domain` entries allowed to sign in, e.g. `me@example.com,@myteam.org`. |
| `TRUSTED_PROXY_HOPS` | `1` on Railway, else `0` | How many proxies in front of the server append to `X-Forwarded-For`. Rate limits are per client address; with the wrong value everyone shares one address (too low) or a sender can invent addresses (too high). |
| `MAX_CONNECTIONS` | `2000` | Most simultaneous connections the server accepts. |
| `SUPER_ADMIN_EMAILS` | unset | Comma-separated emails of the owner(s). An owner is also an admin, and gets **God mode** (Account, then God mode): a read-only view of any non-owner account, up to an hour, logged. Keep it to yourself and use a strong, unique sign-in for that email: whoever controls it can read every account. |
| `DEV_TOOLS` | unset | `1` turns on one-tap test sign-in and sample posts for local work (`pnpm dev` sets it). Ignored when a database or email service is configured. Never set it on a server others can reach. See [`testing.md`](testing.md#local-testing). |
| `ANTHROPIC_API_KEY` | unset | Switches on AI help (Editor's read, wording suggestions and fixing mistakes), using Claude. Unset: AI is off and the app shows nothing about it. See "AI help" below. |
| `AI_MONTHLY_BUDGET_USD` | `5` (**placeholder**) | The most the whole server may spend on AI in a calendar month (UTC), in dollars. When it's reached, AI rests until the next month; writing carries on. `0` rests it at once. |
| `AI_READS_PER_MONTH` | `5` (**placeholder**) | AI requests each account may make in a month. Editor's reads, wording suggestions and fixes share it (the name is from when there were only reads). |
| `AI_NEW_ACCOUNT_READS_PER_MONTH` | `2` (**placeholder**) | The same for accounts younger than 14 days. Never more than `AI_READS_PER_MONTH`. |
| `AI_FAKE` | unset | `1` answers with made-up notes and calls nobody, for local work and tests. Ignored when a database or email service is configured. |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `IMAGES_URL` | unset | Pictures in Cloudflare R2. Set all five or none; some alone, or R2 without `DATABASE_URL`, stops the server. `IMAGES_URL` is the `https` address readers fetch from. None set: in memory without a database, off with one. See "Pictures". |
| `IMAGE_UPLOADS_PER_HOUR` | `200` | Pictures each account may start uploading in an hour. Accounts under 14 days get a quarter. |
| `LEGAL_NAME` | `[company name]` | The legal name shown on the Terms and Privacy pages (`/terms`, `/privacy`). Set it once the company exists. |
| `CONTACT_EMAIL` | `[contact email]` | The address those pages and the copyright-complaint text tell people to write to. Needs to be a real, watched inbox (abuse and privacy requests go here). |

## Which addresses answer

With `PUBLIC_URL` set, a request is answered by the host name it was made to. Letter case, the port and a trailing dot don't matter.

| Host | Gets |
|---|---|
| The one in `PUBLIC_URL` | The app |
| `<handle>.<BLOG_DOMAIN>` | That blog |
| `localhost`, private and loopback IP addresses, names without a dot (a container's name), names ending in `.local`, `.localhost`, `.internal` or `.home.arpa` | The app: nobody can point a public domain at the server under these |
| Anything else, `www.` and the bare domain included | A plain 404 |

`GET /healthz` answers on any host that isn't a blog's, so a host's prober may use whatever name it likes. A health check on any other path must use `PUBLIC_URL`'s host or a private address. A request with no `Host` at all (an HTTP/1.0 probe) is answered as before.

- **Your host's own address stops working** once `PUBLIC_URL` is something else: with `PUBLIC_URL=https://write.example.com`, people must not be using `something.up.railway.app`. Redirect `www.` or the bare domain at your DNS or proxy. If the app itself answers "Nothing is served at this address.", check `PUBLIC_URL`: the server logs the host it expects when it starts.
- **A proxy in front** must pass on the original `Host`, or put it in `X-Forwarded-Host`, which wins when present. One that sends its upstream's private name or address instead still gets the app, but blog subdomains can't work through it.
- **Without `PUBLIC_URL`** the server can't tell its own address from a stranger's, so every host that isn't a blog's gets the app. That is what local development uses.

## AI help

With `ANTHROPIC_API_KEY` set, writers get **Editor's read**: notes about a post, **wording suggestions** for a paragraph or list, and **Fix mistakes** for a paragraph, heading or list, all from `claude-opus-5-6` (medium effort for the read, low for the others). Nothing is sent to Anthropic until a writer allows it, and the Privacy page says what is sent and how long it's kept. Opus needs 30-day data retention, so a key from an organization with zero data retention is refused.

**The quota and the ceiling are placeholders.** The owner hasn't chosen them yet (README §13, [ADR 0002](adr/0002-ai-gateway.md)). The defaults above are deliberately small; choose your own before inviting people.

- **What a read costs** is estimated at about $0.10 for a 2,000-word post (not yet measured), and suggestions for one paragraph at about $0.04. Fixes send one block only, so should cost less than either. Suggestions send the post in a part Anthropic caches for five minutes, so asking again about the same unchanged post costs less: look for `cacheReadTokens` above 0. The server logs every call as one JSON line, `"msg":"ai call"`, with its `kind`, tokens, `costUsd`, time and outcome, and never any text. Measure real posts from those lines.
- **The ceiling is held before each call**: a request reserves the most it could cost (about $0.35 to $0.60) and is settled to the real cost afterwards. So a budget below that rests AI at once, and the last few cents of a month are never used.
- It is this server's own count, at list prices written into `apps/api/src/Ai.ts`. A call that timed out and was retried may be billed twice and counted once. **Also set a spend limit in the Anthropic Console**, which is the real backstop.
- Also limited: 2 calls at once per account, 20 for the server, 20 tries an hour per account, and 60,000 characters per post.
- An answer can take a minute or more. These requests get 170 seconds instead of 45: a proxy in front of the server must not cut them off sooner.
- To try it locally without a key or cost: `AI_FAKE=1 pnpm dev`. Words in a post steer the fake: `[fake:nothing]`, `[fake:slow]`, `[fake:down]`, `[fake:refusal]`.

## Pictures

Phones resize pictures and upload them straight to R2; the bytes don't pass through this server.

1. In Cloudflare, create an R2 bucket and an API token that can read and write objects in it. Set `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` (in the host's secret store) and `R2_BUCKET`.
2. Give the bucket a custom domain that serves nothing else, e.g. `img.example-usercontent.com`, and set `IMAGES_URL` to it, with `https://`.
3. Add a CORS rule to the bucket: allow `PUT` from your `PUBLIC_URL` origin, with the `content-type` header. Without it every upload fails.
4. On that domain, add a Cloudflare response header rule setting `X-Content-Type-Options: nosniff`. A long cache life is safe: a file's name is never reused.

**This has not been tried against a real R2 bucket.** Upload a picture and publish it before inviting anyone, and check that a file larger than the app signed for is refused.

Each account gets 1 GB (100 MB while under 14 days old). Nothing removes unused files yet, and exports don't include pictures. Read [`legal.md`](legal.md) step 6 (illegal images) before strangers can upload.

In test mode files are kept in memory (256 MB for everyone together) and served at `/i/`.

## Postgres

Set `DATABASE_URL` and the server keeps posts, the inbox, blogs and revisions, accounts, sessions, passwords and assistant tokens in Postgres. `/api/status` reports `"storage": "postgres"` and the Test mode banner goes away.

- **Neon:** copy the connection string from the project's dashboard (the pooled one is fine; it ends in `?sslmode=require`) into the host's secret store as `DATABASE_URL`. Never commit it or paste it into chat.
- **Tables are created on startup** (`MIGRATIONS` in `apps/api/src/Db.ts`), under an advisory lock so two instances starting together don't race. Migrations only ever get appended.
- Sign-in link requests and wrong-password counts are rate limited in each server's memory, not the database. Fine for one instance; with several, each has its own counters.
- Backups and branching are the database host's job (Neon keeps history and can branch).
- Developing: the API tests run against memory by default, and against Postgres with `TEST_DATABASE_URL=postgres://… pnpm exec vitest run apps/api --no-file-parallelism` (it empties the tables it uses, so point it at a scratch database). `E2E_DATABASE_URL` does the same for `e2e/postgres.spec.ts`. CI runs both.

## Who can sign up

With a database configured, PocketPress is **invite only** unless you say otherwise (`SIGNUPS=open` to change that).

1. Set `ADMIN_EMAILS` to your own email and sign in. You're an admin: Account, then **Invites**.
2. Enter someone's email and tap Invite. They can then sign up with that email (link, password or Google/Apple) within 14 days; the invite is used up when they do. With email configured they get an invitation by mail, once, when the invite is new; the screen says so. Otherwise send them the address yourself.
3. Anyone else is turned away, on every way in: the emailed link, creating a password account, and Google/Apple. With email configured it says nothing either way (and sends nothing) so it can't be used to find out who has an account; in test mode it says so plainly.
4. Cancel an invite any time before it's used. Re-inviting an email renews its invite and mails nobody, so invites from before email was set up are never sent; to mail one of those, cancel it and invite again.

`SIGNUPS=closed` stops new accounts altogether (invites don't help); existing accounts and admins still sign in. `SIGN_IN_ALLOWLIST` still applies on top of all of this, for tests that need to lock a deployment to a few emails.

## Test mode: no database

Without `DATABASE_URL` the server keeps drafts **in memory**. This is for testing only:

- Every draft on the server is lost when the process restarts, redeploys, or is stopped for being idle.
- The server logs a warning at startup, and `/api/status` reports `"storage": "memory"`.
- The writer shows a yellow "Test mode" banner the whole time.
- Each device keeps its own copy of drafts and inbox fragments in the browser and re-uploads them when it finds the server has lost them. That copy is per browser, so don't rely on it either.
- Run a single instance: two instances would each have their own memory.

## Accounts and email

Every account starts from a one-time link; people can then add a password or a passkey, or use Google or Apple.

- Without `DATABASE_URL`, accounts and sessions are in memory too: a restart signs everyone out. Drafts on each phone are kept and re-upload after signing back in with the same email.
- Link requests are rate-limited per 15 minutes: 5 per email from one address, 15 per email overall, 20 per address and 3,000 for the server. Links last 15 minutes and work once. Sessions last 30 days in an httpOnly, SameSite=Lax cookie.

### Without email (test mode)

With `POSTMARK_TOKEN` and `MAIL_FROM` unset:

- The server logs each link, and the sign-in screen shows it with a warning instead of emailing it.
- That means **anyone who can reach the server can sign in as any email address.** On a deployment other people can reach, set `SIGN_IN_ALLOWLIST` to your own email.

### Email through Postmark

1. In Postmark, verify the sending domain (add its DKIM and Return-Path records, and a DMARC record). Use a subdomain kept for account mail only, so complaints about other mail can't stop people signing in. Get the account approved: until then it only delivers to addresses on the sender's own domain.
2. Set `POSTMARK_TOKEN` (a *server* API token, kept in the host's secret store), `MAIL_FROM` (an address on that domain) and `PUBLIC_URL`.

With them set, sign-in and set/reset-password links are only emailed, never shown or logged, and dev tools stay off. Link and open tracking are turned off on every message. Mail goes to the server's `outbound` stream.

- **At startup** the server sends one message to Postmark's discard address (`test@blackhole.postmarkapp.com`; it counts towards the monthly allowance). If Postmark refuses the token or the sender, the server doesn't start. If Postmark can't be reached, is rate limiting, or the account is still pending, it logs an error and starts.
- **If a send fails**, the person sees the same "Check your email" screen, so failures don't reveal who has an account. The server logs `Sending … failed` with Postmark's status and error code and how many failed in the last hour, and admins see that number on Account and Invites. It isn't retried; the person asks for another link. A message Postmark refuses because of its address (error 300 or 406) is logged but not counted.
- **The sign-in page says when email is failing**, and that passkeys, passwords and Google/Apple still work. That comes only from test messages to the discard address, never from mail to a person, so it can't show who has an account. A check runs when someone asks for a link and the last one is 15 minutes old (2 minutes while failing): at most about 2,900 messages a month if someone keeps asking, usually far fewer. So an outage can take 15 minutes and one request to show.
- **Also emailed:** a new invitation, "a passkey was added", "your password changed" (not for the first password of a new account), and "the owner viewed your account".
- These counts and checks are in each server's memory.

### Bounces and complaints

1. Set `POSTMARK_WEBHOOK_SECRET` to the output of `openssl rand -hex 32`.
2. In Postmark, open the server's `outbound` stream, Webhooks, and add `https://postmark:<the secret>@<your host>/api/webhooks/postmark` for the **Bounce** and **Spam complaint** events. The name before the colon can be anything. Postmark doesn't sign webhooks; the password in the address is its way to authenticate them. "Include content" isn't needed.

An address with a permanent bounce gets no more invitations or notices until someone asks for a sign-in link for it. Then the server tells Postmark to accept the address again (Postmark stops mail to it too) and sends the link. An address that reported us as spam gets no invitations or notices again; links it asks for are still tried, but Postmark refuses them until its support lifts the block. Passkeys, passwords and Google/Apple still work for both.

Without the secret everything else works, but an address that bounced once stays blocked at Postmark until you reactivate it there. To rotate the secret, change both places; reports refused in between (401) are not sent again.

## Blog email lists

With email configured, every post ends with a form for joining the blog's email list. Readers confirm by email before they're added; the writer sees and exports the list on the Blog screen. There is nothing new to set. Without `POSTMARK_TOKEN` and `MAIL_FROM` there is no form. Nothing sends posts to subscribers yet.

- Confirmations go through the `outbound` stream and count towards the Postmark allowance. Limits, per server: 100 sign-ups in 15 minutes and 1,000 a day, with tighter ones per client, blog and address. They're constants in `apps/api/src/subscribe.ts`.
- **Behind a proxy, `TRUSTED_PROXY_HOPS` must be right**, or every reader shares one client limit.
- A reverse proxy or CDN must pass `POST` to `/subscribe` (or `/@<handle>/subscribe`), `/subscribe/confirm` and `/unsubscribe`, and not cache them.

## Sign in with Google or Apple

Each provider turns on when its settings are present; the sign-in screen then shows its button. Set `PUBLIC_URL` first (the server refuses to start without it): it is the address you register with them. The email link keeps working beside them, and the same verified email is the same account whichever way someone signs in. `SIGN_IN_ALLOWLIST` applies to all of them.

| Setting | Notes |
|---|---|
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google Cloud console, APIs & Services, Credentials, OAuth client ID, type "Web application". Add `<PUBLIC_URL>/api/auth/google/callback` as an authorized redirect URI. |
| `APPLE_CLIENT_ID` | A **Services ID** (not the app ID) with Sign in with Apple enabled. Its domain is your `PUBLIC_URL` host and its return URL is `<PUBLIC_URL>/api/auth/apple/callback`. Apple needs HTTPS and a real domain; it won't accept localhost. |
| `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY` | From a Sign in with Apple key (a `.p8` file). Paste the file's text as `APPLE_PRIVATE_KEY` (`\n` for line breaks is fine). The server signs Apple's short-lived client secret from it, so nothing expires. |

Keep the client secrets and the key in the host's secret store, never in the repository. Only an email the provider says is verified is accepted. `GOOGLE_ISSUER` and `APPLE_ISSUER` exist for testing against a stand-in provider and normally stay unset.

## Blogs

Published posts are server-rendered HTML with an inline stylesheet and no JavaScript, about 10 KB a page. With email configured each post ends with a sign-up form (see "Blog email lists").

- **Without `BLOG_DOMAIN`**, a blog lives at `https://<your server>/@<handle>`, with posts at `/@<handle>/<slug>`, tag pages at `/@<handle>/tags/<tag>` and an RSS feed at `/@<handle>/feed.xml`. Nothing to set up. A post's id in the feed is fixed, so feed readers don't show it again when the handle or domain changes.
- **With `BLOG_DOMAIN`**, the same pages are at `https://<handle>.<BLOG_DOMAIN>/`, `/<slug>`, `/tags/<tag>` and `/feed.xml`, and the `/@<handle>` addresses redirect there (301). Requests to a blog subdomain only ever get blog pages (and take one `POST`, the sign-up form): the writer app and `/api` aren't reachable there, and the session cookie (set without a `Domain`) is never sent to blogs. Use a domain separate from the writer's, or at least don't set cookies on the parent domain.
- **Reserved addresses.** Two tiers. *Infrastructure* names (`www`, `api`, `app`, `mail`, `ns1`, `vpn`, `auth`, `oauth`, `settings`, `postmaster`, …) can't be claimed by anyone and never route to a blog. *Official* names (`docs`, `blog`, `help`, `status`, `changelog`, `releases`, `privacy`, `legal`, `info`, …) can only be taken by a writer listed in `ADMIN_EMAILS`. The server also refuses the label the app itself is served on (e.g. `app` when `PUBLIC_URL` is `https://app.<BLOG_DOMAIN>`), so a blog can't shadow the app. The lists are `INFRASTRUCTURE_HANDLES` and `OFFICIAL_HANDLES` in `packages/schema/src/publishing.ts`. A blog that already holds a name keeps it if the list later grows.
- **A `docs` blog for release notes.** Sign in as an admin, open Blog, and set the address to `docs`. It serves at `docs.<BLOG_DOMAIN>`. Each writer has one blog, so use an admin account that doesn't also need a personal one (or invite a second account). With wildcard DNS and TLS for `*.<BLOG_DOMAIN>` nothing else is needed; otherwise add `docs.<BLOG_DOMAIN>` as a custom domain on the service.
- Pages send `Cache-Control: public, max-age=0, s-maxage=60, stale-while-revalidate=600` and an `ETag`: a CDN in front may cache each page for a minute, browsers revalidate with cheap `304`s, and a republished post shows within about a minute without purging anything. Cache by host and path.
- **Reader counts** are made by this server when it answers a post page, and need no setting. Pages an edge cache answers never reach it, so **with a CDN in front the counts run low** (the more popular the post, the lower). Totals are held in memory and written once a minute and on shutdown; a server that's killed outright loses up to the last minute. They're kept 90 days.
- Pages send a strict `Content-Security-Policy` (no scripts; only the page's own stylesheet, by hash; forms only on a post, and only to the blog itself) and `X-Content-Type-Options: nosniff`.
- In test mode blogs are in memory too: a restart takes every blog offline until its writer sets it up and publishes again.

## MCP

Assistants connect at `/mcp`, through OAuth or with an access token made in the app; see [`mcp.md`](mcp.md). It's served by the same process, so nothing extra to deploy. Behind a proxy, make sure it passes the `Authorization` and `Mcp-Session-Id` headers through, and run one instance (MCP sessions are in memory).

**OAuth** is on when `PUBLIC_URL` is an `https` address (or this machine), and in test mode without one. Otherwise it's off, its addresses answer 404, and tokens still work. Tokens are tied to `PUBLIC_URL`: changing it ends every connection. A proxy or CDN in front must pass `/oauth/*` and `/.well-known/*` through uncached. When someone signed in connects an app, the server fetches that app's description, so it needs outgoing `https` and working DNS. It refuses private, loopback and link-local addresses itself; blocking them on the network as well is a good second layer. It doesn't use an HTTP proxy.

## Secrets

Keep host credentials and deploy tokens in your host or CI secret store, never in the repo. Runtime secrets (`DATABASE_URL`, `POSTMARK_TOKEN`, `POSTMARK_WEBHOOK_SECRET`, later AI provider keys) go in as host secrets or environment variables, not into the image.

## Running a public instance

The MIT license covers the code, not the PocketPress name: if you run a public instance, use your own name and domain.

## Per-account limits

Quotas (posts, notes, bytes, revisions) are constants in `packages/schema/src/limits.ts`. Request rates per account can be tuned with environment variables, each a whole number: `WRITES_PER_MINUTE` (600), `READS_PER_MINUTE` (1800), `PUBLISHES_PER_MINUTE` (30), `EXPORTS_PER_HOUR` (6), `MCP_CALLS_PER_MINUTE` (120). Counts are kept in memory per process, so with N processes behind a balancer the real limit is up to N times higher.

## When the server is busy or being deployed

Phones back off by themselves (2 s doubling to 5 min, jittered) and obey a `Retry-After` header on 429 and 503 answers, so a rate limiter or a reverse proxy that is shedding load can slow every phone down by setting it. Any other 4xx on a post makes that post wait until it is edited. Nothing to configure.
