# 0012: Theme tweaks and custom CSS

- **Status:** Accepted in part, 2026-12-22: [`decisions.md`](../decisions.md), "Accent colour, the free theme tweak". Accent colour is free and built. The paid tweaks wait for a paid plan; custom CSS is still a proposal.
- **Builds on:** README §2.3, Publishing in [`../decisions.md`](../decisions.md).

## Questions for the owner

1. **Which tweaks are free?** README §3 makes them paid. (Recommended: accent colour free, the rest paid.) **Answered: as recommended.**

## What's there now

Three themes, each a set of tokens and a layout. The stylesheet is put in every page and allowed by hash. A theme is stored as an id from a closed list (`paper`, `plain`, `night`).

## Proposal: tweaks

- **A blog may change** accent and background colour, body and heading font (from a list of system fonts), text size and column width. Stored as `tweaks` beside `themeId`. The renderer merges them.
- **Values are chosen or range-checked, never free text**, so they can't break out of the stylesheet. `safe()` stays as the second guard.
- **Keep it readable.** If text falls below 4.5:1 contrast, adjust it and say so.
- **The revision stores the tweaks it was published with only if the post overrides the theme.** Otherwise changing the blog's look should change every post, as it does today.
- **Preview** in the frame that already exists.

## Proposal: custom CSS, if it ever comes

Parse it on the server and rebuild it from an allowed list of properties and selectors, under one wrapper. No `@import`, no `url()`, no fixed positioning, and a size cap. The platform's Report link must stay visible whatever the CSS says. Paid only, and not for new accounts.

This is a lot of care for few people. Wait until tweaks demonstrably aren't enough.

## Traps

- **The CSP hash is cached by theme id.** With tweaks the key must be the stylesheet itself, or one blog's page gets another's hash and loses its styling.
- **`themeCss` keeps every result in memory for good.** Fine for three, not for thousands. Bound it.
- **`ThemeId` is a closed list.** An app that doesn't know a new theme can't read the blog's settings. Teach the app to fall back first, then add themes.
- **Export** writes `tokens.json`: include the tweaks.
- **Dark and light** is set by checking for the id `night`. Derive it from the background colour.
