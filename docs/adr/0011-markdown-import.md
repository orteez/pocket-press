# 0011: Markdown import

- **Status:** Accepted in part: step 1 is built (Markdown import, 2026-12-22, in [`../decisions.md`](../decisions.md)). Steps 2 and 3 are still proposals.
- **Builds on:** README §2.1 ("import and export only"), Full export as a zip in [`../decisions.md`](../decisions.md).

## Questions for the owner

None for step 1. Before step 2: which blog services matter most to the people you'll invite?

## Why

Export exists and import doesn't, so nobody can bring a blog here, and our own export can't be read back.

## Proposal

Runs on the phone, loaded only when asked for, like export. Imported posts are drafts that sync normally.

- **Accepts** one or more `.md` files, or a zip of them, including our own export.
- **Front matter:** `title`, `tags` and `date`. With no title, use a first `#` heading.
- **Text becomes blocks:** paragraphs, headings (deeper than 3 become 3), quotes, lists, dividers, and bold, italic, code and links. Text is stored as `human`.
- **What doesn't fit** (tables, code blocks, footnotes, HTML, nested lists) is kept as plain text, never dropped, and the summary says which posts to check: "42 imported. 3 have tables that were kept as text."
- **Images** keep their outside address until [0004](0004-images.md), then are copied in.
- **Nothing is published by importing**, and no existing post is changed.
- **Importing twice** makes duplicates unless the file came from our export and the same post is still here. Then say so and skip it.

**The test that matters:** export, import, export again, and get the same files. Run it over the export tests' posts.

The parser: write one for this subset, or bring in `markdown-it`. Check which is smaller once loaded on demand. A new dependency in the writer needs the owner's yes, since it counts against the byte budget.

## Traps

- **2,000 blocks a post and 500 per sync, 2,000 posts and 64 MiB an account.** Check before starting, not halfway.
- **600 writes a minute.** A thousand posts take a couple of minutes. Show progress and let the engine pace itself.
- **Zip files can expand enormously.** Cap the total size and count, and ignore folders in names.
- **Links between imported posts** point at the old site. List them; don't guess.
- **New accounts can publish 5 posts a day**, so someone moving a 200-post blog is stuck for weeks. An admin needs a way to lift that for one person.

## Steps

1. Markdown files and our own zip. _Built._
2. WordPress, Ghost, Substack or Medium exports, in the order people ask.
3. Old addresses redirecting to new ones, with [0005](0005-custom-domains.md). Without it, moving a blog loses its links.
