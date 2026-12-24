# Performance

`pnpm perf` builds the writer and measures it in Chromium as an iPhone 14 with the CPU slowed 4x, then compares with `perf/baseline.json`. It fails if a timing is more than 30% (plus 8 ms) over the baseline, a size grows more than 2%, or more frames hitch. After a deliberate change, run `PERF_UPDATE=1 pnpm perf` and commit the new baseline with a line here saying why.

What it measures: gzip bytes of the startup JS (what the first screen needs), all JS and CSS; first paint and the moment the posts list appears; tap to editor, back to list and open-a-sheet, each until the next painted frame; typing latency (key to painted frame, median and 95th percentile); release of a swipe to the new text on screen; and frames over 50 ms during swipes.

Timings are relative: run it on the same machine before and after. It isn't run in CI, where shared runners are too noisy.

## 2026-12-13: calmer editing and a faster start

| | before | after |
|---|---|---|
| Startup JS (gzip) | 279,941 B | 146,185 B |
| First paint | 156 ms | 120 ms |
| Posts list shown | 207 ms | 167 ms |
| Tap post to editor | 81 ms | 49 ms |
| Back to list | 82 ms | 78 ms |
| Open a sheet | 58 ms | 42 ms |
| Typing, median / 95th | 36 / 57 ms | 33 / 43 ms |
| Swipe release to new text | 195 ms | 59 ms |

What changed:
- **Swipe** changes the text at release and slides the new card in; it used to wait ~150 ms for the old card to leave.
- **On-demand screens.** The editor (tiptap, ProseMirror), Blog, Inbox, Capture and Assistants load after the list is up. They're fetched once the phone has been idle for a couple of seconds, and the service worker caches them (the build writes `asset-manifest.json`) so they work offline. A loaded screen renders without a loading pass.
- **Local-first start.** Someone already signed in on this phone sees their posts without waiting for the server to confirm the session; if it's gone, the sign-in screen replaces the list.
- `@pocketpress/editor/ids` for the id helpers, so the list doesn't pull in the whole editor.

## 2026-12-22: bytes after the features since 12-16

Baseline not rewritten.

| gzip bytes | baseline | before | after | budget |
|---|---|---|---|---|
| Startup JS | 154,554 | 158,958 | 155,656 | 157,645 |
| All JS | 302,631 | 314,848 | 306,670 | 308,683 |
| CSS | 6,620 | 8,040 | 8,040 (over) | 6,752 |

Sign-in now loads on demand, the on-demand screens other than the editor share one chunk (`screens.ts`), unused tiptap extensions are no longer bundled, and the module-preload polyfill is off.


## 2026-12-22: new byte baseline

The owner accepted the sizes with passkeys, the zip export and the spam checks in. Only the three byte numbers were rewritten; timing baselines are unchanged.

| gzip bytes | old baseline | new baseline |
|---|---|---|
| Startup JS | 154,554 | 156,163 |
| All JS | 302,631 | 313,200 |
| CSS | 6,620 | 8,049 |

## 2026-12-22: CSS trimmed

Image blocks and Editor's read had taken CSS to 8,197 bytes, 13 under the limit (baseline plus 2%). It is now 8,018, with the same look. Baseline not rewritten.

- `button` and `ul` are reset once, at the top of `app.css`. Don't repeat `border: 0; background: none` or `list-style: none; margin: 0; padding: 0`.
- The slash menu and the block picker share their rules, as do other identical pairs.
- `-apple-system` is gone from font lists (`system-ui` covers it), and so are colour fallbacks in `editor.css` for variables the app always defines.

## 2026-12-22: JS baseline raised for import, email, OAuth and suggestions

The owner asked for it once those were merged. Only the two JS numbers were rewritten; CSS and timing baselines are unchanged. No dependency was added.

| gzip bytes | old baseline | new baseline |
|---|---|---|
| Startup JS | 156,163 | 157,415 |
| All JS | 313,200 | 330,074 |

About 11 kB of the growth is Markdown import, mostly a chunk (`import-*.js`) fetched only when someone imports. The rest is wording suggestions, about 1.6 kB, and smaller additions since the last baseline.

## 2026-12-22: total JS and CSS baselines raised for five features

The owner asked for it once images, the email list, the accent colour, reader counts and Fix mistakes were merged. Only these two numbers were rewritten; startup JS and timing baselines are unchanged. No dependency was added.

| gzip bytes | old baseline | new baseline |
|---|---|---|
| All JS | 330,074 | 340,685 |
| CSS | 8,049 | 8,432 |

Images are about half of the JS growth (about 5.6 kB), then Fix mistakes (2.2 kB), the email list, the accent colour and reader counts (about 1 kB each). Startup JS is 158,534, inside its limit.

## 2026-12-24: CSS baseline raised for dark mode

The owner allowed it: CSS was at the limit (8,600 bytes), and the proposed dark mode takes it to about 9,200. Only `bytes.css.gzip` was rewritten, 8,432 to 9,200.

## 2026-12-24: CSS baseline raised for dark mode as built

The entry above was an estimate. Built on top of the Options row, dark mode measures 9,479 bytes, past the limit that 9,200 allows. The same build without it is 8,933, so dark mode and its colour tokens cost about 550 bytes. Only `bytes.css.gzip` was rewritten, 9,200 to 9,479.

## 2026-12-24: CSS baseline raised for the toast above sheets

`main` had reached 9,619 bytes, 49 under the limit that 9,479 allows. Moving the Undo toast to the top while a sheet is open adds 57, which makes 9,676. Trimming got under the limit only by giving up the slide from the top or the offset under the ghost banner, and then by 2 bytes. Only `bytes.css.gzip` was rewritten, 9,479 to 9,676.
