import { Block } from "@pocketpress/schema"
import { Exit, Schema } from "effect"
import { neverSynced, type LocalStore, type PostRecord } from "./store.ts"

const decodeBlocks = Schema.decodeUnknownExit(Schema.Array(Block))

const read = (key: string): unknown => {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

/**
 * Drafts used to live in localStorage under `pp.<email>.`. Move them into the store once, so
 * nothing written before this version is lost, then remove the old keys.
 */
export const migrateFromLocalStorage = async (store: LocalStore): Promise<void> => {
  const prefix = `pp.${store.account}.`
  const index = read(`${prefix}index`) as Record<string, { title?: string; updatedAt?: string }> | null
  const deleted = read(`${prefix}deleted`) as Array<string> | null
  if (!index && !deleted) return
  const records: Array<PostRecord> = []
  for (const [postId, entry] of Object.entries(index ?? {})) {
    const exit = decodeBlocks(read(`${prefix}blocks.${postId}`))
    if (Exit.isFailure(exit) || exit.value.length === 0) continue
    const blocks = exit.value
    const old = read(`${prefix}sync.${postId}`) as { revs?: Record<string, number>; synced?: Record<string, string>; title?: string } | null
    const wasSynced = old?.synced && Object.keys(old.synced).length > 0
    records.push({
      postId,
      title: entry.title ?? "",
      blocks,
      updatedAt: entry.updatedAt ?? new Date().toISOString(),
      // Old sync state can't say which server it came from: the next sync treats the post as
      // known to the server (and re-uploads it if a test-mode server has restarted since).
      synced: wasSynced
        ? {
          revs: old.revs ?? {},
          blocks: old.synced!,
          order: blocks.map((b) => b.id).filter((id) => old.synced![id] !== undefined),
          title: old.title ?? null,
          remoteVersion: null,
          serverEpoch: "legacy"
        }
        : neverSynced
    })
  }
  for (const postId of deleted ?? []) {
    records.push({ postId, title: "", blocks: [], updatedAt: new Date(0).toISOString(), synced: { ...neverSynced, serverEpoch: "legacy" }, deleted: true })
  }
  await store.put(records)
  for (const key of Object.keys(localStorage)) if (key.startsWith(prefix)) localStorage.removeItem(key)
}
