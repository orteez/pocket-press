# 0006: Email subscribers

- **Status:** Accepted in part, 2026-12-22: free to collect and export, paid to send (question 1), a Postmark broadcast stream (question 3). Step 1 is built. The postal address (question 2) is open. See "Email subscribers, step 1 (2026-12-22)" in [`../decisions.md`](../decisions.md).
- **Needs:** [0003](0003-email.md) first. README §2.6.

## Questions for the owner

1. **Free or paid?** README §3 puts subscribers in the paid plan. (Recommended: anyone can collect addresses and export them; sending is paid.)
2. **What postal address goes in each email?** US law (CAN-SPAM) requires one. Many writers won't want their home address shown, so they need to be asked, or be offered ours.
3. **Provider for bulk mail.** (Recommended: a separate Postmark broadcast stream at first, SES when volume makes the price matter.)

## Proposal

- **Signing up:** a plain HTML form at the end of posts, posting to the server. No JavaScript. Always confirmed by email before anything is sent. The answer is the same whether or not the address was already there.
- **Sending is a choice made at publish**, off by default: "Also email 214 subscribers". Once per post, ever. Updating a post never sends again.
- **The email** is made by `packages/renderer` from the published revision, never the draft: same words, simple layout, a link to the web version, and an unsubscribe link.
- **Unsubscribing takes one click**, with no sign-in or questions. Gmail requires the `List-Unsubscribe` and `List-Unsubscribe-Post` headers from senders of more than about 5,000 messages a day, and expects spam reports under 0.1%, never reaching 0.3% (checked 2026-12-22). Do it from the first email.
- **The writer owns the list:** CSV export with address, date confirmed and status, in the zip too. Import only for paid, established accounts, with a statement that people agreed, and a small first send.
- **No open or click tracking.** We tell readers we don't track them. Show sent, bounced and unsubscribed.
- **Sending goes through a table** of `(post, subscriber)` rows with a status, worked through at a steady rate and safe to restart. A unique key on the pair is what stops anyone being mailed twice.
- **Limits:** a new account sends to at most 50. Bounces over 5% or complaints over 0.3% stop that writer's sending and tell an admin.

## Considered and not proposed

- **Handing the list to Buttondown, Mailchimp or similar:** quick, but the writer's list then lives in someone else's product.
- **Weekly digests, segments, paid subscriptions:** later, if asked for.

## Traps

- **The form is a way to flood strangers' inboxes** with confirmations. Limit per address, per blog and per client, with an abuse test. A blog page's CSP currently has `form-action 'none'`, and blog hosts answer only `GET`: both need a narrow exception.
- **Blog pages are cached**, so the form can't carry a per-visitor token. Rely on confirmation and limits.
- **One writer's spam hurts every writer's delivery.** The spam check on publish must also run on send.
- **Subscribers are other people's personal data.** They need a line on the Privacy page and a way to be erased, and they go with the account.
- **Emails can't be unsent.** Offer a test send to yourself and a minute to cancel.

## Steps

1. Form, confirmation, list, export, unsubscribe. No sending.
2. Email rendering, test send, the send table, bounce handling.
3. Limits, admin view, plan check.
