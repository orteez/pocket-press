# 0004: Images

- **Status:** Accepted, 2026-12-22 (Images, in [`../decisions.md`](../decisions.md)). Steps 1 to 3 are built; step 4 isn't.
- **Builds on:** README §4 and §11, Publishing and Limits on one account in [`../decisions.md`](../decisions.md).

## Questions for the owner

1. **Storage account.** (Recommended: Cloudflare R2, as README §4 says.)
2. **How much per account?** (Recommended: 1 GB free, 10 GB paid.)

## What's there now

- `image` is a block type, and the renderer draws it from `attrs.src` and `attrs.alt` with the block's text as the caption. The spam check counts outside images as links.
- **The editor keeps images but can't edit them** (step 1, done: see Keeping blocks the editor can't edit in `decisions.md`). App versions from before it destroy an image they open and edit.

## Proposal

**Order matters: first ship an editor that keeps image blocks it can't edit**, and wait until phones have it (the service worker can keep an old version for a while). Then ship the rest.

- **An image block** has `attrs: { imageId, width, height, alt }`. The address is worked out when rendering, not stored, so files can move. The caption is the block's text, so captions get versions; the picture doesn't.
- **On the phone:** resize to at most 2,000 px on the long side, encode as WebP or JPEG, and keep the result in IndexedDB until it's uploaded. Re-encoding also removes the location data cameras add. The image shows at once from the local copy.
- **Upload:** ask the API for a one-time upload address, `PUT` straight to storage, then confirm. The API checks size and real file type on confirm and makes a 1,000 px copy. Bytes never pass through the server's 8 MiB body limit or the event loop.
- **Uploads have their own queue**, retried like syncs. Text never waits for a picture. Publishing does: "1 image is still uploading".
- **Serving:** from a separate domain with a long cache life, names that can't be guessed, and `Content-Type` and `nosniff` set. The blog CSP's `img-src` narrows from any `https:` to that host, except for outside images in older posts.
- **Limits:** 5 MB after resizing, 50 per post, the account quota above, and an upload rate. New accounts get less.
- **Deleting:** revisions and other devices may still use an image, so nothing is deleted at once. A daily job removes files that no draft or kept revision has mentioned for 30 days. Deleting the account removes them all.
- **Export:** the zip gets `images/`, and Markdown and HTML point at it.
- **Description (`alt`):** ask for it, never block on it. AI can suggest one later ([0001](0001-ai-writing-help.md)).

Storage is an interface with an in-memory version, so tests and test mode need no account. R2 costs $0.015 per GB a month with 10 GB free and no charge for downloads (checked 2026-12-22).

## Considered and not proposed

- **Images in Postgres:** backups and memory grow for no benefit.
- **Resizing on request at the edge:** ties us to one host. Two sizes made once are enough.
- **SVG and animated GIF:** SVG can carry script, and GIFs are huge. Refuse both with a clear message.
- **Versions of a picture:** wait until someone asks.

## Traps

- **30 KB a page excludes images**, but layout shift doesn't. Always write `width` and `height`.
- **iPhones take HEIC photos.** Safari converts on the canvas; other browsers may fail. Test on real phones.
- **Resizing a 48-megapixel photo can crash a tab.** One at a time, in a worker.
- **Two phones, one image:** the other phone gets the block before the upload finishes. Show a placeholder, not a broken picture.
- **The zip writer has no ZIP64** and builds in memory. A gigabyte of images needs streaming or several files.
- **Illegal images** need a plan before uploads open to strangers: see step 6 of [`../legal.md`](../legal.md).

## Steps

1. The editor keeps unknown and image blocks untouched. Ship and wait.
2. Storage interface, both stores' records, upload endpoints, quotas, abuse tests.
3. Insert, caption and describe in the editor. The upload queue. E2e: offline insert, app killed mid-upload, publish while uploading.
4. Export and cleanup job. Paste and drag on desktop.
