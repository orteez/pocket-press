# Step 1: editor spike

> **A record of step 1, not a description of today's editor.** Steps 1 to 4 are built since. Notably, tapping an `alt` phrase now opens a popover, desktop shortcuts are Mod+Alt+←/→, and lists exist. See [`decisions.md`](decisions.md). The list under "Please judge these on a real device" still needs a person with a phone.

Goal (README §12): Tiptap in a PWA on an iPhone in Safari, with a `VariantBlock` node, swipe to cycle variants, and an `alt` inline mark with a chip picker. **Done when it feels good on a real phone.** That last part needs a human with a phone.

## Run it on your phone

```sh
pnpm install
pnpm dev
```

Vite prints a `Network:` URL (e.g. `http://192.168.1.20:5173`). Open it in Safari on an iPhone on the same Wi-Fi. Optionally Share → Add to Home Screen to try it as a standalone PWA.

The app first asks you to sign in: enter any email, and since there's no email service yet, tap **Open sign-in link** on the next screen. Then it opens on your posts list. On first run (no posts on this device or the server) it adds a demo post, **Welcome to PocketPress**, that shows every editor feature; open it to try them. **+ New post** starts an empty one.

## What's in it

- Tinted blocks hold more than one version. Swipe sideways to flip; ‹ › also work. The dots show position; violet = AI version.
- Dashed phrases are `alt` spans. Tap one for the chip picker: choose, add or remove options, or keep the current one and drop the rest.
- Select text in one paragraph and tap **Alt** to make your own `alt` span.
- **+ Version** copies the current block text into a new version you can edit. A 6th version opens "Too many versions" to choose one to drop.
- The orange-outlined block simulates a sync conflict from two devices; tap its label to pick.
- **Preview** shows what publishing would snapshot: active versions only.
- Autosaves on every pause; no save button.

## Please judge these on a real device

1. **Swipe vs scroll.** Scroll the page by dragging over a block with version dots, including slightly diagonal drags. Scrolling should never flip a version.
2. **Swipe vs selection.** Long-press to select a word inside a block with version dots, then drag the selection handles sideways. That should never flip a version.
3. **Swipe vs caret.** Tap to place the caret, then swipe. Does the keyboard stay up? Does the caret land somewhere sensible?
4. **Swipe feel.** Distance needed (about 22% of the block width or a quick flick), and animation speed.
5. **Toolbar docking.** With the keyboard open, the toolbar should sit right above it and follow it as it opens and closes, including after scrolling.
6. **Chip picker.** Tapping a dotted phrase opens the sheet. After picking, does the keyboard come back as expected?
7. **Haptics.** `navigator.vibrate` works on Android Chrome, but **iOS Safari has no web haptics**. Real haptics on iPhone come with the Capacitor wrapper (step 7).

The tuning constants are at the top of `packages/editor/src/gesture.ts`.

## Verified so far (emulated, not a real phone)

In Playwright with iPhone 14 emulation and real touch events through CDP: swipe left/right cycles versions; mostly-vertical drags and short drags don't; tapping an alt span opens the picker and choosing updates the text; the version cap prompt, conflict picker, Enter-for-new-block, Alt from a selection, autosave across reload and Preview all work, with no console errors. Emulation can't show the on-screen keyboard, iOS selection handles or the real feel of the gesture, so items 1 to 6 above still need a device.

## Known gaps (deliberately out of the spike)

- List and image blocks; Markdown import/export.
- IndexedDB, the sync queue, and a server (step 3). (Done since: see decisions.md.)
- The real renderer and themes (step 4); Preview is a stand-in.
- The AI sidecar (step 5); the AI versions in the demo are seed data.
- Splitting a block with Enter keeps all versions on the first half; the second half starts with one version.
- The writer bundle is ~690 KB (220 KB gzip), largely Effect Schema used to validate saved data. Fine for a spike; code-split or validate lazily later.
