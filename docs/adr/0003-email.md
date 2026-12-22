# 0003: Sending account email

- **Status:** Accepted in part, 2026-12-22: Postmark (question 1). See "AI writing help and account email (2026-12-22)" in [`../decisions.md`](../decisions.md). The sending domain (question 2) is open. Steps 1 to 3 are built; see also "Postmark mailer" and "Invitations, account notices and bounces" there.
- **Builds on:** Accounts, Controlling sign-ups and God mode in [`../decisions.md`](../decisions.md).

## Questions for the owner

1. **Provider: Postmark or Amazon SES?** (Recommended: Postmark.)
2. **Which domain sends it?** This needs the final product name (README §13).

## What was there before step 1

`Mailer` had one method, `sendSignInLink`, and one implementation, which logged the link and showed it in the browser. **Without email configured that's still so, and then anyone who can reach the server can sign in as any email.** The code already changes behaviour when `kind` is `"email"`: `PUBLIC_URL` becomes required, dev tools go off, and refusals stop revealing who has an account.

## Proposal

- **Postmark over HTTPS with `fetch`**, no library. At this volume a sign-in link arriving in seconds matters more than price. Third-party listings put 10,000 emails at about $15 a month with Postmark, against about $1 with SES (checked 2026-12-22; confirm before signing up).
- **Settings:** `POSTMARK_TOKEN` and `MAIL_FROM`. Both or neither; one alone stops the server at startup.
- **Messages:** sign-in link, set or reset password, invitation, "a passkey was added", "your password changed", and "the owner viewed your account" (promised under God mode). Plain text plus simple HTML, no tracking and no images. Turn off the provider's click tracking: it rewrites sign-in links.
- **If sending fails**, the person sees the same answer as always, so failure doesn't reveal who has an account. Log it, count it, and show admins when the last hour's sends are failing.
- **Bounces and complaints** arrive by webhook at a public endpoint, with a secret, a rate limit and an abuse test. An address that hard-bounced isn't mailed again until its owner asks for a new link.
- **DNS:** SPF, DKIM and DMARC on a subdomain used only for account mail. Newsletters ([0006](0006-email-subscribers.md)) use another, so a blog's spam complaints can't stop people signing in.

## Considered and not proposed

- **SES:** much cheaper at volume, but starts in a sandbox and leaves bounce handling to us. The interface makes it easy to change later.
- **Our own SMTP server:** deliverability is a full-time job.

## Traps

- **`kind` is a security switch, not a label.** A half-configured mailer that reports `"email"` while failing to send locks everyone out. Test-send at startup or on an admin button.
- **Mail scanners open links.** Opening one doesn't sign in by itself; keep it so.
- **Existing passkeys, passwords and Google/Apple still work when email is down.** Say so on the sign-in page if sends are failing.
- **Invites already exist** that were never emailed. Don't send them all on the first deploy.

## Steps

1. The Postmark `Mailer`, sign-in and password links, startup checks, docs in `deploying.md`.
2. Invitations and account notices. Webhook.
3. Update the Privacy page's "[email provider, once chosen]" and the list in [`../legal.md`](../legal.md).
