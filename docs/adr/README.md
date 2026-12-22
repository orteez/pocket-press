# Decision proposals (ADRs)

One file per part of PocketPress that isn't built yet: what the code already gives us, what we'd do, what else was considered, and the traps. **An ADR decides nothing until its status says Accepted.** What is decided lives in [`../decisions.md`](../decisions.md).

| # | Topic | Build step (README §12) | Status | Waiting on the owner for |
|---|---|---|---|---|
| [0001](0001-ai-writing-help.md) | How AI helps someone write | 5 | Accepted | Nothing |
| [0002](0002-ai-gateway.md) | AI gateway: models, cost, privacy | 5 | Accepted in part | Free quota, spending ceiling (step 1 and suggestions built with placeholders) |
| [0003](0003-email.md) | Sending account email | Before inviting anyone | Accepted in part, built | Sending domain, a Postmark account |
| [0004](0004-images.md) | Images | 4 (left over) | Accepted (steps 1 to 3 built; step 4, export and cleanup, isn't) | A Cloudflare R2 account and image domain |
| [0005](0005-custom-domains.md) | Custom domains | 6 | Accepted in part | Platform domain, Cloudflare account (step 1, unknown hosts and feed ids, is built) |
| [0006](0006-email-subscribers.md) | Email subscribers | 6 | Accepted in part | Postal address (only sending needs it). Step 1, the list, is built |
| [0007](0007-billing.md) | Paid plan | 6 | Proposed | Price, payment company |
| [0008](0008-native-apps.md) | iOS and Android apps, voice notes | 7 | Proposed | Developer accounts, in-app purchase |
| [0009](0009-mcp-oauth.md) | OAuth for assistants | Any time | Accepted (steps 1 and 2 built; step 3, trying real assistants, isn't) | Nothing |
| [0010](0010-more-than-one-server.md) | Running more than one server | When one isn't enough | Proposed, deferred | Nothing yet |
| [0011](0011-markdown-import.md) | Markdown import | Any time | Accepted in part | Step 1 is built. Step 2: which blog services matter most |
| [0012](0012-custom-themes.md) | Theme tweaks and custom CSS | 6 and 8 | Accepted in part (free accent colour built) | Nothing until there is a paid plan |
| [0013](0013-analytics.md) | Reader counts without cookies | 8 | Accepted, built | Nothing |

## Suggested order

1. **0003 Email.** Built, but needs a domain and an account. Until it's switched on anyone who can reach the server can sign in as anyone, so nobody can be invited. 0006 and parts of 0005 and 0007 need it too.
2. **0001 and 0002 AI.** The next build step, and one of the three things the README leads with. Writers can get much of it today through [an assistant](../mcp.md#good-things-to-ask).
3. **0004 Images.** Built except export and cleanup. Phones need the version that keeps image blocks (its step 1) before pictures are switched on.
4. **0005, 0006, 0007.** Domains and subscribers are what people would pay for, so billing comes last of the three.
5. **0008 Apps**, once the web version is what we want in a store.

0009 (what's left of it) and 0011 are small and independent. 0010 and the rest of 0012 can wait for a reason.

## How one becomes a decision

1. The owner answers its questions.
2. Append a dated entry to [`../decisions.md`](../decisions.md) with what was chosen, and update the index there.
3. Set the ADR's status to `Accepted` (with the entry's name) or `Rejected` (with why). Leave the text: it's the reasoning at the time.
4. Build it. If building proves the ADR wrong, the new entry in `decisions.md` wins.

An agent asked to build one of these checks its status first. If it's still Proposed, ask the owner its questions rather than taking the recommendation as an answer.

## Writing one

Next number, short file name, and these parts: **Status**, **Questions for the owner**, **What's there now** (checked against the code), **Proposal**, **Considered and not proposed**, **Traps**, **Steps**. Prices and outside rules carry the date they were checked.
