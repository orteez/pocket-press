import { Block, type PostSummary } from "@pocketpress/schema"
import { Exit, Schema } from "effect"
import { newId, nowIso } from "@pocketpress/editor"

// Device-local copy of each draft. Step 3 replaces localStorage with IndexedDB and a durable queue.
const decode = Schema.decodeUnknownExit(Schema.Array(Block))

/**
 * Everything below is kept per account, under `pp.<email>.`: two people signing in on one
 * phone never see each other's drafts. Keyed by email rather than user id because email is
 * what survives a test-mode server restart, and the device copy must outlive those.
 */
let scope = "pp.anonymous."
export const setAccountStorage = (email: string) => {
  scope = `pp.${email}.`
}
/** Remove this account's drafts from the device (sign out). */
export const clearAccountStorage = (email: string) => {
  const prefix = `pp.${email}.`
  for (const key of Object.keys(localStorage)) if (key.startsWith(prefix)) localStorage.removeItem(key)
}

const blocksKey = (postId: string) => `${scope}blocks.${postId}`
const syncKey = (postId: string) => `${scope}sync.${postId}`
const indexKey = () => `${scope}index`
const deletedKey = () => `${scope}deleted`
const SEEDED = "seeded"
export const isSeeded = () => localStorage.getItem(scope + SEEDED) !== null
export const markSeeded = () => localStorage.setItem(scope + SEEDED, "1")

const read = (key: string): unknown => {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}
const write = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* quota or private mode: keep going in memory */
  }
}

export const loadBlocks = (postId: string): ReadonlyArray<Block> | null => {
  const exit = decode(read(blocksKey(postId)))
  return Exit.isSuccess(exit) && exit.value.length > 0 ? exit.value : null
}
export const saveBlocks = (postId: string, blocks: ReadonlyArray<Block>) => write(blocksKey(postId), blocks)

/** What the posts list knows about a post this device has a copy of. */
export interface LocalPost {
  postId: string
  title: string
  excerpt: string
  updatedAt: string
}

export const loadIndex = (): Record<string, LocalPost> => {
  const v = read(indexKey())
  return v && typeof v === "object" ? (v as Record<string, LocalPost>) : {}
}
export const saveLocalPost = (post: LocalPost) => write(indexKey(), { ...loadIndex(), [post.postId]: post })
export const localPost = (postId: string): LocalPost | undefined => loadIndex()[postId]

/** Forget a post on this device, and remember to delete it on the server if that fails now. */
export const forgetPost = (postId: string) => {
  const index = loadIndex()
  delete index[postId]
  write(indexKey(), index)
  localStorage.removeItem(blocksKey(postId))
  localStorage.removeItem(syncKey(postId))
  write(deletedKey(), [...new Set([...pendingDeletes(), postId])])
}
export const pendingDeletes = (): Array<string> => {
  const v = read(deletedKey())
  return Array.isArray(v) ? (v as Array<string>) : []
}
export const deleteConfirmed = (postId: string) => write(deletedKey(), pendingDeletes().filter((id) => id !== postId))

/** What this device last confirmed with the server. */
export interface SyncState {
  revs: Record<string, number>
  /** Canonical JSON of each block as last synced. */
  synced: Record<string, string>
  /** Title as last synced. */
  title?: string
}
export const loadSyncState = (postId: string): SyncState => {
  const s = read(syncKey(postId)) as SyncState | null
  return s && typeof s === "object" && s.revs && s.synced ? s : { revs: {}, synced: {} }
}
export const saveSyncState = (postId: string, s: SyncState) => write(syncKey(postId), s)

export const emptyParagraph = (): Block => {
  const vid = newId("v_")
  return { id: newId("b_"), type: "paragraph", variants: [{ id: vid, content: [], source: "human", createdAt: nowIso() }], activeId: vid, rev: 0 }
}

/** Create a post on this device. It reaches the server on its first sync. */
export const createLocalPost = (title = "", blocks: ReadonlyArray<Block> = [emptyParagraph()]): string => {
  const postId = newId("p_")
  saveBlocks(postId, blocks)
  saveLocalPost({ postId, title, excerpt: "", updatedAt: nowIso() })
  return postId
}

/** Merge server and device lists: newest first, device-only posts included, pending deletes hidden. */
export const mergePosts = (server: ReadonlyArray<PostSummary> | null): Array<LocalPost & { onServer: boolean }> => {
  const deleted = new Set(pendingDeletes())
  const merged = new Map<string, LocalPost & { onServer: boolean }>()
  for (const p of Object.values(loadIndex())) merged.set(p.postId, { ...p, onServer: false })
  for (const p of server ?? []) {
    const local = merged.get(p.postId)
    // The device copy may be newer (unsynced edits); prefer whichever changed last.
    merged.set(p.postId, local && local.updatedAt > p.updatedAt ? { ...local, onServer: true } : {
      postId: p.postId, title: p.title, excerpt: p.excerpt, updatedAt: p.updatedAt, onServer: true
    })
  }
  return [...merged.values()].filter((p) => !deleted.has(p.postId)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}
