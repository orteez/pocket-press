# Before real people use it: what's built, and what only a person can do

PocketPress has the pieces a service needs so it doesn't get its operator in trouble. The code can't do the rest; this is the list.

## Built

- Terms of Service and Privacy Policy pages (`/terms`, `/privacy`), as **drafts**.
- Account deletion and a full data download, both in Account.
- A "Report" link in every blog's footer, a report form (`/report`), and an admin screen (Account, then Reports) to take a blog down or put it back.
- Readers joining a blog's email list confirm by email and can leave or delete their address; the Privacy page says so.
- A "By continuing you agree" line with links on the sign-in page.

## To do before inviting anyone

1. **Form the company** (California LLC: Secretary of State filing, then the Statement of Information; check current fees and the $800 minimum franchise tax). Set `LEGAL_NAME`.
2. **Have a lawyer review the Terms and Privacy text.** Fill the bracketed gaps: company, county, retention periods. Then bump `LEGAL_UPDATED`.
3. **Make `CONTACT_EMAIL` a real inbox** and also create `abuse@` and `privacy@` on the domain. Check it daily.
4. **Have the reader counts paragraph checked.** We say they need no consent because nothing is stored on or read from the reader's device and no address is kept with them ([`adr/0013-analytics.md`](adr/0013-analytics.md)). The lawyer should confirm that, including for EU and UK readers.
5. **Check what the Privacy page says about Postmark** (chosen and listed; [`adr/0003-email.md`](adr/0003-email.md)). The company name, server locations and 45-day retention come from Postmark's EU privacy page and ActiveCampaign's privacy policy, read 2026-12-22. Accept Postmark's data processing agreement when you open the account.

## To do before blogs are public

6. **Register a DMCA designated agent** with the US Copyright Office (small fee, renew every three years), and put the agent's details in the Terms (replace "[designated agent registration pending]"). Without it, the safe harbor for user-posted content doesn't apply.
7. **Decide who handles reports, and how fast.** Copyright notices: remove promptly and tell the writer. Anything involving children: remove, keep the report, and file with NCMEC's CyberTipline (required for US providers who learn of it). Keep a note of each decision.
8. **Put the blog domain on the Public Suffix List** when you move blogs to subdomains, so one writer's cookies can't reach another's blog and browsers' phishing lists don't block everyone for one bad blog.
9. **Search for conflicting "PocketPress" trademarks** before spending on a brand.

## Worth checking

- Accessibility: California courts take accessibility claims seriously. The app's contrast and the blog themes haven't been measured against WCAG 2.2 AA.
- Dependencies: some editor extensions can have commercial licenses; audit before charging money.
- Before AI features send drafts to a provider: name it on the Privacy page, with what is sent and how long it's kept ([`adr/0002-ai-gateway.md`](adr/0002-ai-gateway.md)).
- If you charge: California's automatic-renewal rules, sales tax elsewhere, and a payment processor's terms.
- Insurance: cyber liability and media/E&O.
- If you have users in the EU/UK: GDPR rights are mostly covered by export and delete; you may need a representative once you're past a handful of users.
