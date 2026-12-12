# Decisions log

Short records of choices made while building, newest last. Open questions for the owner live in README §13.

## 2026-12-12: Toolchain
- **pnpm workspaces**, no Turborepo/Nx yet. Packages export TypeScript source directly (`"exports": "./src/index.ts"`); no build step for internal packages until a server app needs one.
- **TypeScript 5.9**, not 7.0. TS 7 (the native port) is out, but 5.9 is the safer default for editor tooling and libraries today. Revisit at step 2.
- **Vitest** for unit tests, `happy-dom` for editor tests that need a DOM.
- **Effect 4.2** (current stable). The brief's §6 sketch used v3 names; the real schema uses the v4 API: `Schema.Literals([...])`, `Schema.Union([...])`, `Schema.Record(key, value)`, checks via `.check(Schema.isMinLength(1), ...)`, and `Result` instead of `Either`.

## 2026-12-12: Data model additions (packages/schema)
- `Block.variants` is checked at the schema level: 1 to `MAX_VARIANTS` (5).
- `Block.conflict?: boolean` added: set by the sync conflict rule so the UI can ask the writer to pick (README §6 says "flag the block"; this is the flag).
- `ResolvedBlock` added: what a published revision stores per block (active content only, `alt` marks collapsed).
- The sync conflict rule is a pure function, `applyBlockOp`, so the API can wrap it in a transaction and it's unit tested without a database. At the cap, a conflict evicts the oldest non-active AI variant first, then the oldest non-active one; incoming writer text is never dropped.

## 2026-12-12: Editor model (packages/editor)
- One ProseMirror node, `variantBlock`, for paragraph/heading/quote (the type is an attribute). Its **live content is the active variant**; the other variants live in a node attribute. Swapping writes the live text back into the active variant, then loads the target. This keeps normal ProseMirror editing (typing, marks, undo) working unchanged on the visible text.
- Dividers use Tiptap's `horizontalRule` with a `blockId`. **List and image blocks are not in the spike** (they come with step 3).
- A plugin keeps blocks well-formed after every transaction: unique `blockId`s (Enter/paste clone attributes, so the copy becomes a fresh one-variant block), at least one variant, and `rev + 1` whenever a block's content changes. The AI stale guard and sync both rely on `rev`.
- An `alt` span's visible text is the truth for its active option, so editing the phrase in place updates that option.
- Swipe rules are in `packages/editor/src/gesture.ts` (touch only; locks only on a clearly horizontal move before long-press and with no selection; `touch-action: pan-y`). Desktop and accessibility fallback: ‹ › buttons on each multi-version block and Alt+←/→.
- Ids use `crypto.getRandomValues`, not `randomUUID`, because the latter is missing over plain http on a LAN IP, which is how a phone reaches the dev server.

## 2026-12-12: Backend runtime is Node
- Owner's call: **Node** (not Bun) for `apps/api` and `apps/blog`, using Effect's Node platform (`@effect/platform-node`).
- The repo pins Node 22+ via `engines` and `.nvmrc`.
