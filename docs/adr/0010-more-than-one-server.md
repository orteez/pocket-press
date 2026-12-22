# 0010: Running more than one server

- **Status:** Proposed, deferred, 2026-12-22. Written down so nobody adds a second instance and finds out the hard way.

## When to pick this up

Any of these, not before: deploys that must not pause writing; one server above half its CPU at busy times after the cheap fixes; or a host that requires two. **A bigger server is the first answer**, and Postgres already holds everything that must last.

## What breaks today with two

| Kept in one process's memory | With two servers | Fix |
|---|---|---|
| MCP sessions | An assistant's next call can reach the server that doesn't know it | Send a client to the same server, or go stateless when `effect/ai` allows |
| Sign-in, report, passkey and per-account rate limits | Limits double | Move sign-in limits to Postgres. The rest can stay doubled |
| Blog page cache | Up to `BLOG_CACHE_SECONDS` (5 s) stale. A takedown can also take that long | Accept, or Postgres `LISTEN/NOTIFY` |
| Per-account sync queue | Two syncs for one account wait on the database lock and hold connections | Accept: correctness comes from the lock |
| `DB_POOL_MAX` | Connections double | Divide by the number of servers |
| "One account download at a time" | One per server | Accept |

**Safe already:** migrations (advisory lock), sessions and sign-in links, passkey challenges, publishing and the conflict rule.

**Coming, and worth building right the first time:** the AI quota and spending ceiling ([0002](0002-ai-gateway.md)), the newsletter queue ([0006](0006-email-subscribers.md)), and daily jobs ([0004](0004-images.md), [0005](0005-custom-domains.md)). Keep them in Postgres from the start, and take an advisory lock before a job runs.

## Proposal

When needed: two servers and nothing new to run. No Redis until something measured needs it. Test by running the e2e suite's two-phone specs with each phone on a different server and one database.

## Considered and not proposed

- **Redis now:** another service to run and pay for, to fix problems we don't have.
- **Splitting blogs into `apps/blog`** (README §5): the best first split if readers ever slow writers down, since blog pages only read. An edge cache does most of that for free, because pages already send the right headers.
