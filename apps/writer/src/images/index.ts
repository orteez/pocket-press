import { newId, nowIso } from "@pocketpress/editor/ids"
import { imageIdOf, imageUrl, type Block } from "@pocketpress/schema"
import { lsGet, lsSet } from "../safeStorage.ts"
import { Uploader, type ImageApi } from "./queue.ts"
import { prepareImage } from "./resize.ts"
import { ImageRecords, type ImageRecord } from "./store.ts"

export { ImageProblem } from "./resize.ts"

/** Set once this device has a picture, so start-up knows to resume uploads. */
export const usedImagesKey = (account: string) => `pp.${account}.images`
/** The server's image address, remembered so pictures can be added and shown with no connection. */
export const imageBaseKey = (account: string) => `pp.${account}.imageBase`

export interface Images {
  /** Resize a picked file, keep it here, start uploading it, and return the block that shows it. */
  readonly add: (file: Blob) => Promise<Block>
  /** For the editor: an address to show a picture from, this device's copy first. Returns a cleanup. */
  readonly show: (imageId: string, use: (src: string | null) => void) => () => void
  /** For the preview frame, which can't reach blob: addresses: pictures of these blocks as addresses it can load. */
  readonly previewSources: (blocks: ReadonlyArray<Block>) => Promise<Map<string, string>>
  /** Which of these posts' pictures haven't reached the server, and why if it refused one. */
  readonly waiting: (blocks: ReadonlyArray<Block>) => Promise<{ count: number; problem?: string | undefined }>
  readonly subscribe: (f: () => void) => () => void
  readonly kick: () => void
  readonly dispose: () => void
}

const asDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })

const idsIn = (blocks: ReadonlyArray<Block>) => blocks.flatMap((b) => (b.type === "image" ? imageIdOf(b.attrs) ?? [] : []))

export const openImages = async (account: string, api: ImageApi & { status(): Promise<{ readonly images?: string | undefined }> }): Promise<Images> => {
  const records = await ImageRecords.open(account)
  const uploader = new Uploader(records, api)
  const kick = () => void uploader.kick()
  const onVisible = () => { if (document.visibilityState === "visible") kick() }
  window.addEventListener("online", kick)
  document.addEventListener("visibilitychange", onVisible)
  kick()

  // A post opened straight from a link draws before the first sync: ask the server then.
  const serverSrc = async (imageId: string) => {
    const base = lsGet(imageBaseKey(account)) ?? (await api.status().then((s) => s.images, () => undefined))
    return base ? new URL(imageUrl(base, imageId, true), window.location.origin).href : null
  }
  const small = (r: ImageRecord) => new Blob([r.small], { type: r.type })

  return {
    add: async (file) => {
      const prepared = await prepareImage(file)
      const imageId = newId("img_") + newId()
      // Kept before the block exists, so a block on this device always has its picture.
      lsSet(usedImagesKey(account), "1")
      await records.put({ ...prepared, imageId, uploaded: false })
      kick()
      const variantId = newId("v_")
      return {
        id: newId("b_"), type: "image", attrs: { imageId, width: prepared.width, height: prepared.height, alt: "" },
        variants: [{ id: variantId, content: [], source: "human", createdAt: nowIso() }], activeId: variantId, rev: 0
      }
    },
    show: (imageId, use) => {
      let url: string | undefined
      let stopped = false
      let retry: ReturnType<typeof setTimeout> | undefined
      const ask = async () => {
        const src = await serverSrc(imageId)
        if (stopped) return
        use(src)
        // No connection yet: try again, so the picture appears once there is one.
        if (src === null) retry = setTimeout(() => void ask(), 10_000)
      }
      void records.get(imageId).catch(() => undefined).then((r) => {
        if (stopped) return
        if (!r) return void ask()
        url = URL.createObjectURL(small(r))
        use(url)
      })
      return () => {
        stopped = true
        clearTimeout(retry)
        if (url) URL.revokeObjectURL(url)
      }
    },
    previewSources: async (blocks) => {
      const sources = new Map<string, string>()
      for (const id of idsIn(blocks)) {
        const r = await records.get(id)
        const src = r ? await asDataUrl(small(r)) : await serverSrc(id)
        if (src) sources.set(id, src)
      }
      return sources
    },
    waiting: async (blocks) => {
      let count = 0
      let problem: string | undefined
      for (const id of new Set(idsIn(blocks))) {
        const r = await records.get(id)
        if (!r || r.uploaded) continue
        count++
        problem ??= r.problem
      }
      return { count, problem }
    },
    subscribe: (f) => uploader.subscribe(f),
    kick,
    dispose: () => {
      window.removeEventListener("online", kick)
      document.removeEventListener("visibilitychange", onVisible)
      uploader.dispose()
      records.close()
    }
  }
}
