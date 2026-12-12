import { Block } from "@pocketpress/schema"
import { Exit, Schema } from "effect"
import { newId } from "@pocketpress/editor"

// Device-local copy of each draft. Step 3 replaces localStorage with IndexedDB and a durable queue.
const decode = Schema.decodeUnknownExit(Schema.Array(Block))
const blocksKey = (postId: string) => `pp.blocks.${postId}`
const syncKey = (postId: string) => `pp.sync.${postId}`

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

/** What this device last confirmed with the server, per block. */
export interface SyncState {
  revs: Record<string, number>
  /** Canonical JSON of each block as last synced. */
  synced: Record<string, string>
}
export const loadSyncState = (postId: string): SyncState => {
  const s = read(syncKey(postId)) as SyncState | null
  return s && typeof s === "object" && s.revs && s.synced ? s : { revs: {}, synced: {} }
}
export const saveSyncState = (postId: string, s: SyncState) => write(syncKey(postId), s)

/**
 * The draft being edited lives in the URL (?post=…), so the same link opens it on another
 * device. Without one, reuse this device's last draft or start a new one.
 */
export const currentPostId = (): string => {
  const url = new URL(window.location.href)
  const id = url.searchParams.get("post") ?? localStorage.getItem("pp.lastPost") ?? newId("p_")
  localStorage.setItem("pp.lastPost", id)
  if (url.searchParams.get("post") !== id) {
    url.searchParams.set("post", id)
    history.replaceState(null, "", url)
  }
  return id
}

export const startNewPost = (): void => {
  const url = new URL(window.location.href)
  const id = newId("p_")
  localStorage.setItem("pp.lastPost", id)
  url.searchParams.set("post", id)
  window.location.assign(url)
}
