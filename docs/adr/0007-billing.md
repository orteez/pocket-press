# 0007: Paid plan

- **Status:** Proposed, 2026-12-22
- **Builds on:** README §3 and [`../legal.md`](../legal.md).

## Questions for the owner

1. **Price.** AI is the main cost per writer: up to about $5 a month for a heavy one ([0002](0002-ai-gateway.md)). Payment fees and a domain are small next to it.
2. **Payment company.** (Recommended: one that is the *merchant of record*, such as Paddle, because it handles sales tax and VAT everywhere. Stripe costs less and is nicer to build with, but tax registration becomes ours.)
3. **Do early invited writers get something for life?** Easier to decide before launch.
4. **Is the company formed?** Nothing here starts before that.

## What's there now

No plans, prices or payment code. The renderer has a `branding` option that hides "Made with PocketPress", and nothing sets it.

## Proposal

- **One paid plan**, monthly or yearly. Two prices, no tiers.
- **Limits come from one place:** `limitsFor(plan)` in `packages/schema`, used by the server to refuse and by the writer to explain. No `if (paid)` elsewhere.
- **Checkout and card details stay on the payment company's pages.** We store a customer id, plan, status and end date.
- **The webhook is the truth.** Check its signature, store the event id so repeats do nothing, and fetch the current subscription rather than trusting the order events arrive in. A daily job compares ours with theirs.
- **The upgrade appears where the need does:** connecting a domain, reaching the AI quota, sending to subscribers. No banners while writing.

### When someone stops paying

**Nothing they wrote is lost, hidden or locked.** Posts stay published, everything stays exportable, and drafts stay editable.

| Feature | After the paid period |
|---|---|
| Failed payment | 14 days of everything working, with a notice |
| Custom domain | 30 days, then redirects to the subdomain |
| Subscribers | List kept and exportable, sending stops |
| Images over the free quota | Kept and served, no new uploads |
| AI | Free quota |
| Branding | The footer line returns |

## Considered and not proposed

- **Charging for AI by use:** makes people count instead of write.
- **A free trial with a card:** the free plan is the trial.

## Traps

- **In-app purchase.** Apple's rules for selling subscriptions in an iOS app differ by country: see [0008](0008-native-apps.md). Settle it before building checkout.
- **Cancelling must be as easy as joining.** California's automatic-renewal rules apply (see `legal.md`); have a lawyer check the wording.
- **Deleting an account must cancel the subscription first.** If that call fails, stop and say so: never erase the account and keep charging.
- **`branding` is baked into cached pages.** A plan change must bump the blog's stamp.
- **Self-hosted servers** with no payment keys should have everything on, not everything locked.

## Steps

1. `limitsFor`, with everyone on a plan set by an admin. This also covers gifts and early writers.
2. Checkout, webhook, the plan section in Account.
3. The end-of-plan rules, each with a test that moves the clock.
