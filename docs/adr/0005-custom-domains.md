# 0005: Custom domains

- **Status:** Accepted in part, 2026-12-22. **Step 1 is accepted and built**: see "Unknown hosts and feed ids" in [`../decisions.md`](../decisions.md). Everything else is still Proposed and waits on the questions below.
- **Builds on:** README §8, Publishing in [`../decisions.md`](../decisions.md).

## Questions for the owner

1. **The platform domain** (`BLOG_DOMAIN`). Every writer's DNS record will point at it, so it can't change later without breaking them.
2. **A Cloudflare account** for that domain, with an API token as a new setting.
3. **When someone stops paying, how long does their domain keep working?** (Recommended: 30 days, then redirect to the subdomain for as long as the DNS points at us.)

## What's there now

`BlogAddress` turns a host into a handle, for `BLOG_DOMAIN` subdomains only. **A host it doesn't recognise falls through to the writer app.** _(Until step 1. Now it gets a 404 when `PUBLIC_URL` is set.)_ Pages, feeds and canonical links get their address from `urlFor(handle)`.

## Proposal

**Cloudflare for SaaS**, as README §4 says. 100 domains are included, then $0.10 each a month, up to 50,000 (checked 2026-12-22).

- **Recommend `www` or `blog`, not the bare domain.** Bare domains need Cloudflare's Enterprise plan, or a DNS host that offers ALIAS or flattened records. The app explains: use `www.amy.com`, and forward `amy.com` to it at the registrar.
- **A `domains` table:** host (unique), user, status, provider id, last check, last error. Status is `pending`, `verifying`, `active` or `failed`, with the reason in words.
- **Setting up:** the writer types the domain. The app shows the exact records with copy buttons, checks with backoff, and says what it sees ("amy.com still points at Squarespace").
- **Serving:** the host lookup checks active domains, cached like handles, including misses. **Any other host gets a plain 404**, never the app.
- **One home per blog.** Once active, the subdomain redirects (301) to the domain, and canonical links, feed and sitemap use it. The subdomain is kept for good.
- **When DNS breaks:** a daily check. After three failed days, tell the writer by email and in the app, and stop redirecting so the subdomain works again. Keep the setup for 30 days.

## Considered and not proposed

- **Our own certificates (Caddy, Let's Encrypt):** cheaper per domain and works on any host, but renewals, rate limits and storage become ours. Worth another look if we leave Cloudflare.
- **Selling domains:** support and refunds for thin margins.

## Traps

- **Domain takeover.** If a writer removes a domain here but leaves the DNS, the next person to claim it gets their site. Require the TXT proof every time, including for a domain seen before.
- **`301` is remembered by browsers.** Redirect only once the certificate is live, and use `302` for the first week.
- **RSS readers see every post again**, because the feed's `guid` is the post's address. _(Done in step 1: it is the post's id.)_ Switch it to a fixed id before the first domain goes live, and accept one repeat then.
- **The spam check's "own links"** come from `ownHost`, which must learn about domains, or a writer's own links count against them.
- **Takedowns** go by user, so they cover the domain. Add a test.
- **Caching:** changing a domain must bump the blog's stamp, as a handle change does.
- **Cloudflare in front changes the client address.** Recheck `TRUSTED_PROXY_HOPS`, or every reader shares one rate limit.
- **Handles are free for anyone after an account is deleted.** Domains must not be: release them at the provider in the same step.

## Steps

1. Unknown hosts get a 404. Fixed feed ids. Both are worth doing now. **Built.**
2. Store, provider interface with a fake, serving by domain.
3. The setup screen, checks, email on failure.
4. Tie it to the paid plan ([0007](0007-billing.md)).
