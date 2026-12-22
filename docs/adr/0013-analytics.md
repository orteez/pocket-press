# 0013: Reader counts without cookies

- **Status:** Accepted and built, 2026-12-22 ([`../decisions.md`](../decisions.md), "Reader counts"). Where building differed, that entry wins.
- **Builds on:** README step 8, and the Privacy page's promise: no trackers.

## Questions for the owner

1. **Do we want this at all?** Numbers change what people write. README §1 has "no social feed" for a similar reason. (Recommended: yes, but small and on its own screen, never on the posts list.)

## Proposal

- **Views per post per day, and the site a reader came from** (its name only). That's all: no visitors, places, devices or time on page.
- **Counted on the server** from the page request. No script, pixel, cookie or stored address, so blog pages stay as they are and there's nothing to ask consent for. Confirm that last part when the Privacy page is reviewed.
- **Stored as totals:** `(post, day, source, count)`. Held in memory, added to Postgres once a minute. Sources beyond the top 20 a day become "other".
- **Obvious bots are left out** by name, and the screen says "about". Numbers are rounded for the writer once over 1,000.
- **The writer's own visits** can't be told apart, since blogs never see the session. Say so.

## The real problem: caching

Pages may be cached at the edge for a minute (`s-maxage=60`), and those views never reach us. Options:

| Option | Accuracy | Cost |
|---|---|---|
| Count only what reaches the server | Low for popular posts | Nothing |
| Read totals from the edge's own logs | Good | Tied to one host |
| Stop caching at the edge | Good | Loses the protection it gives |

Start with the first while there's no edge in front. Move to the second with [0005](0005-custom-domains.md), which brings Cloudflare anyway.

## Considered and not proposed

- **Plausible, Fathom and similar:** good products, but they need a script, and pages have none.
- **Unique visitors through a daily hash of the address:** it's personal data in many places, for a number that is still wrong.

## Traps

- **Anyone can inflate a count.** Never use it for ranking or payment.
- **A source can be spam** ("cheap-pills.example"). Show names as plain text, never links, and run them past the blocked list.
- **RSS readers fetch on a timer.** Don't count the feed as views.
- **Counts go when the post or account does**, and belong in the data download.
