# 0001: How AI helps someone write

- **Status:** Accepted 2026-12-22, with the recommended answers below. See "AI writing help and account email (2026-12-22)" in [`../decisions.md`](../decisions.md). Step 1 (Editor's read) is built; see "AI gateway and Editor's read (2026-12-22)". Step 2 (wording for a paragraph) is built; see "Wording suggestions (2026-12-22)". Step 3 (fix mistakes) is built; see "Fix mistakes (2026-12-22)".
- **Builds on:** README §2.4, [MCP for assistants](../decisions.md). The server side is [0002](0002-ai-gateway.md).

## Questions for the owner

1. **Do suggestions wait in the sheet until the writer keeps one?** README §2.4 says results are always added as versions. This proposes that only the kept ones are. (Recommended: yes.)
2. **May the AI see the writer's published posts to match their voice?** (Recommended: yes, as a separate setting, off at first.)
3. **Is it all right that the first feature built doesn't rewrite anything?** (Recommended: yes. See the next section.)

## The main suggestion: feedback first, rewriting second

README §2.4 is mostly a list of rewrites. Rewriting is the easy thing to build, and the thing most likely to make every PocketPress blog sound the same:

- People who wrote essays with a feedback-tuned model produced essays more alike and less varied than people writing alone. The sameness came from the text the model contributed; the parts people wrote themselves were unaffected ([Padmakumar and He](https://arxiv.org/abs/2309.05196)).
- Asked for *grammar edits only*, models still changed the meaning of the text significantly. Heavy users said the result was less creative and not in their voice ([Abdulhai and others](https://arxiv.org/abs/2603.18161)).

Neither study tests feedback against rewriting, so "feedback keeps the voice better" is our inference. It also fits the rule the product is built on: nothing but the writer replaces the writer's text.

So use the model as a **reader** first, an **editor of small things** second, and a **source of wording** last.

## Proposal

### 1. Editor's read (build first)

One button on a post. The AI reads it all and returns at most five notes, each tied to a block and quoting the words it's about.

| Note | Example |
|---|---|
| Question | "You say the move was a mistake, but not what it cost you. What happened?" |
| Lost me | "Who is Dana? This is the first mention." |
| Strongest line | "This is the best sentence in the post, and it's in paragraph six." |
| Repeats | "This makes the same point as the second paragraph." |
| Check this | "'Most startups fail in year one': is there a source?" |

- **No replacement text in a note.** A writer who wants wording asks for it on that block.
- It says what works as well as what doesn't, and "nothing to flag" is a valid answer. A model told to find five problems finds five.
- "Check this" lists claims worth checking. It never says a claim is true or false: the model has no source for that.
- Notes aren't versions and aren't part of the post. Keep them on the device, dismissable, and drop a note once the words it quotes are gone.

### 2. Shape of the post

A one-line summary of every block ("what this paragraph does"), listed in order. Seeing the argument in ten lines shows a gap or a wrong order faster than rereading. It may suggest an order; the writer does the moving.

### 3. Fix mistakes

Spelling, grammar and punctuation, returned as **a list of small replacements** (`find`, `replace`, `why`), never as a rewritten paragraph. The server builds the version from the list and refuses any item that isn't in the text, touches a number, link, code or quotation, or changes more than a few words. That holds "grammar" to grammar by code, not by asking nicely. The result is one version, shown with the word diff `VariantSheet` already has.

### 4. Suggest wording

For a paragraph, sentence or phrase. What makes three suggestions worth reading:

- **Each does something different, and says what.** "Shorter", "Starts with the smell of the kitchen", "Plainer, loses the joke". Three paraphrases of one idea are one suggestion.
- **The whole post goes along as context**, with the block marked. A paragraph on its own gets generic answers and repeats words used just above it.
- **Facts stay put.** Code checks that numbers, names, links and quotations in the suggestion were in the original, and drops a suggestion that adds one.
- **Voice comes from examples, not adjectives.** With the setting on, send two or three short passages the writer published. Use only `human` versions, or the model learns from itself. Text like "warm but professional" produces the same prose for everyone.
- **An optional few words from the writer** ("less formal, keep the ending") beat any preset mode.

### 5. From notes to a draft

README §2.5's "Shape", for inbox fragments:

1. The AI asks up to three questions the fragments leave open. The writer answers or skips.
2. It returns an **outline made of the writer's own sentences**, moved but not reworded, with headings, and a marked gap where something is missing.

It doesn't fill the gaps with prose. A draft of mostly AI text is what an assistant's `create_draft` is for, and that is labelled as such.

### 6. Small jobs around the post

Title options, the line under the title, tags from those already in use, and image descriptions once there are images. Low risk to the writer's voice, and tedious by hand.

### When someone is stuck

On an empty block, offer three *questions* that could lead to the next paragraph. Not the next paragraph.

## How suggestions reach the post

Suggestions arrive in a bottom sheet. **Keep** adds one as an `ai` version next to the writer's text, not in use; **Use** also switches to it. The rest go when the sheet closes. A block holds five versions, so adding three at a time fills it on the second try and starts asking the writer what to delete.

If the text changed while the AI was working, the sheet says "You've edited this since" and shows the suggestions against the new text. Keeping one then marks it `stale`.

## Considered and not proposed

- **Grey text completing the sentence as you type.** It puts the model's phrase in the writer's head before their own, and costs a request per pause.
- **A chat panel.** Hard to use with a thumb, and it moves the work away from the text. Writers who want one can [connect an assistant](../mcp.md).
- **"Write a post about…"** The AI is an editor, not a ghostwriter (README §1).
- **Suggestions nobody asked for**, scores, and "sounds like AI" detectors. The first interrupts, and the others are guesses that look like facts.

## Knowing whether it's any good

- **Before it ships:** 30 to 50 real passages (the owner's, or with permission), covering humour, a list, non-English text, a quotation, and one that needs no changes. Code checks facts kept, length, and that suggestions differ. A person reads the rest blind, with the original among the choices. How often the original wins is the number to watch.
- **After:** count asked, kept, used, and still in use at publish, per mode. Counts only, never text. A mode that is rarely kept gets fixed or removed.

## Traps

- **`rev` is not enough for the stale guard.** The editor also bumps it when a version is added or swiped to, so keeping one suggestion would make the others look stale. Compare the text that was sent with the text in use now, and treat `rev` as the quick check.
- **`addVariant` switches to the new version unless told `activate: false`.** Forgetting it replaces the writer's text on screen.
- **New `mode` values break older apps.** `AiMode` is a closed list, and an app that doesn't know a value can't read the post. Ship an app that tolerates unknown modes first, or reuse the existing nine.
- **A conflict relabels AI text.** `applyBlockOp` files the incoming version as `human`, even if it was the AI's. Harmless today; it matters once voice examples are chosen by `source`. Keep the original source when this is built, with a test in `packages/schema`.
- **An AI version the writer then edits stays `ai`.** Decide what the label means then ("started as AI" is honest) before anything counts on it.
- **Lists are one block with lines.** Suggestions must keep the number of items unless asked, and formatting and links must survive or be reported lost.

## Steps

1. Gateway ([0002](0002-ai-gateway.md)) and Editor's read. Nothing touches the post, so mistakes are cheap.
2. Suggest wording for a paragraph, in the sheet, with the fact checks.
3. Fix mistakes.
4. Phrases (as `alt` options), titles, shape of the post.
5. Notes to a draft. Voice examples.

**Done when** e2e shows: a suggestion never changes the text in use; editing during a request never loses a keystroke; AI switched off in Settings hides every entry point and the server refuses the calls.
