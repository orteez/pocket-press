import { newId, nowIso } from "@pocketpress/editor"
import { blockKey, excerptOf, mergeBlocks, type Block, type PostDraft } from "@pocketpress/schema"
import { deleteDb, done, openDb, request } from "./idb.ts"

/** What this device last confirmed with the server for one post. */
export interface Synced {
  /** Server rev of each block. */
  readonly revs: Readonly<Record<string, number>>
  /** Canonical JSON of each block as last confirmed. Also the block order the server has. */
  readonly blocks: Readonly<Record<string, string>>
  readonly order: ReadonlyArray<string>
  readonly title: string | null
  /** The server's version of the post when last downloaded. */
  readonly remoteVersion: number | null
  /** Which server process confirmed it (`/api/status` startedAt): spots a wiped test server. */
  readonly serverEpoch: string | null
}

export const neverSynced: Synced = { revs: {}, blocks: {}, order: [], title: null, remoteVersion: null, serverEpoch: null }

/** One post on this device. Blocks are the device's current text, synced or not. */
export interface PostRecord {
  readonly postId: string
  readonly title: string
  readonly blocks: ReadonlyArray<Block>
  /** Last local change, or the server's updatedAt for downloaded posts. Sorts the list. */
  readonly updatedAt: string
  readonly synced: Synced
  /** Deleted here; the server delete hasn't gone through yet. */
  readonly deleted?: true
}

/** Block identity for sync. The local `rev` counts keystrokes and isn't compared. */
export const canonical = (b: Block): string => blockKey(b)

export const sameBlocks = (a: ReadonlyArray<Block>, b: ReadonlyArray<Block>): boolean =>
  a.length === b.length && a.every((x, i) => canonical(x) === canonical(b[i]!))

/** True when the record has changes the server hasn't confirmed. */
export const hasUnsyncedChanges = (r: PostRecord): boolean => {
  if (r.deleted) return true
  if (r.title !== (r.synced.title ?? "")) return true
  if (r.blocks.length !== r.synced.order.length) return true
  return r.blocks.some((b, i) => r.synced.order[i] !== b.id || r.synced.blocks[b.id] !== canonical(b))
}

/** The record as the server has it. */
export const fromServer = (post: PostDraft, serverEpoch: string | null): PostRecord => ({
  postId: post.postId,
  title: post.title,
  blocks: post.blocks,
  updatedAt: post.updatedAt,
  synced: {
    revs: Object.fromEntries(post.blocks.map((b) => [b.id, b.rev])),
    blocks: Object.fromEntries(post.blocks.map((b) => [b.id, canonical(b)])),
    order: post.blocks.map((b) => b.id),
    title: post.title,
    remoteVersion: post.version,
    serverEpoch
  }
})

export const emptyParagraph = (): Block => {
  const vid = newId("v_")
  return { id: newId("b_"), type: "paragraph", variants: [{ id: vid, content: [], source: "human", createdAt: nowIso() }], activeId: vid, rev: 0 }
}

export interface ListEntry {
  readonly postId: string
  readonly title: string
  readonly excerpt: string
  readonly updatedAt: string
  /** Has changes that haven't reached the server. */
  readonly unsynced: boolean
  /** Never reached the server. */
  readonly local: boolean
}

const dbName = (account: string) => `pocketpress:${account}`
const POSTS = "posts"
const META = "meta"

/**
 * This account's drafts on this device, in IndexedDB. Survives closing the app; the sync
 * engine works from it. Each post is one record, and updates are read-modify-write in one
 * transaction, so the editor and the sync engine can't overwrite each other's changes.
 */
export class LocalStore {
  private listeners = new Set<(postIds: ReadonlyArray<string>) => void>()
  private constructor(private readonly db: IDBDatabase, readonly account: string) {}

  static async open(account: string): Promise<LocalStore> {
    const db = await openDb(dbName(account), 1, (db) => {
      db.createObjectStore(POSTS, { keyPath: "postId" })
      db.createObjectStore(META)
    })
    return new LocalStore(db, account)
  }

  /** Remove the account's data from this device (sign out). */
  static async destroy(account: string): Promise<void> {
    await deleteDb(dbName(account))
  }

  close() {
    this.db.close()
  }

  /** Called with the ids of posts that changed, whoever changed them. */
  subscribe(f: (postIds: ReadonlyArray<string>) => void): () => void {
    this.listeners.add(f)
    return () => this.listeners.delete(f)
  }
  private emit(postIds: ReadonlyArray<string>) {
    if (postIds.length > 0) for (const f of this.listeners) f(postIds)
  }

  async get(postId: string): Promise<PostRecord | undefined> {
    const r = await request(this.db.transaction(POSTS).objectStore(POSTS).get(postId)) as PostRecord | undefined
    return r?.deleted ? undefined : r
  }

  /** Every record, tombstones included. For the sync engine. */
  async all(): Promise<Array<PostRecord>> {
    return (await request(this.db.transaction(POSTS).objectStore(POSTS).getAll())) as Array<PostRecord>
  }

  async list(): Promise<Array<ListEntry>> {
    return (await this.all())
      .filter((r) => !r.deleted)
      .map((r) => ({
        postId: r.postId, title: r.title, excerpt: excerptOf(r.blocks), updatedAt: r.updatedAt,
        unsynced: hasUnsyncedChanges(r), local: r.synced.serverEpoch === null
      }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  /**
   * Atomically change one record. `f` gets the current record (undefined if none) and
   * returns the new one, `undefined` to leave it, or `null` to delete it.
   */
  async update(postId: string, f: (r: PostRecord | undefined) => PostRecord | null | undefined): Promise<PostRecord | null | undefined> {
    const tx = this.db.transaction(POSTS, "readwrite")
    const posts = tx.objectStore(POSTS)
    const current = (await request(posts.get(postId))) as PostRecord | undefined
    const next = f(current)
    if (next === null) posts.delete(postId)
    else if (next !== undefined) posts.put(next)
    await done(tx)
    if (next !== undefined) this.emit([postId])
    return next
  }

  async put(records: ReadonlyArray<PostRecord>): Promise<void> {
    const tx = this.db.transaction(POSTS, "readwrite")
    for (const r of records) tx.objectStore(POSTS).put(r)
    await done(tx)
    this.emit(records.map((r) => r.postId))
  }

  /** A new post, on this device only until the next sync. */
  async create(title = "", blocks: ReadonlyArray<Block> = [emptyParagraph()]): Promise<string> {
    const postId = newId("p_")
    await this.put([{ postId, title, blocks, updatedAt: nowIso(), synced: neverSynced }])
    return postId
  }

  /**
   * The writer's edit: new title and blocks. Pass `base`, the record the editor started from,
   * and if the store changed underneath (a sync landed), the edit is merged three-way instead
   * of overwriting it. Returns what was stored.
   */
  async saveEdit(
    postId: string,
    title: string,
    blocks: ReadonlyArray<Block>,
    base?: { readonly title: string; readonly blocks: ReadonlyArray<Block> }
  ): Promise<PostRecord | undefined> {
    const now = nowIso()
    const next = await this.update(postId, (r) => {
      if (!r) return { postId, title, blocks, updatedAt: now, synced: neverSynced }
      if (r.deleted) return undefined
      if (!base || sameBlocks(r.blocks, base.blocks)) {
        return { ...r, title: base && r.title !== base.title && title === base.title ? r.title : title, blocks, updatedAt: now }
      }
      return {
        ...r,
        title: title === base.title ? r.title : title,
        blocks: mergeBlocks(base.blocks, blocks, r.blocks, now),
        updatedAt: now
      }
    })
    return next ?? undefined
  }

  /** Delete on this device; leaves a tombstone until the server confirms. */
  async remove(postId: string): Promise<void> {
    await this.update(postId, (r) => (!r ? undefined : r.synced.serverEpoch === null ? null : { ...r, deleted: true }))
  }

  async getMeta<T>(key: string): Promise<T | undefined> {
    return (await request(this.db.transaction(META).objectStore(META).get(key))) as T | undefined
  }
  async setMeta(key: string, value: unknown): Promise<void> {
    const tx = this.db.transaction(META, "readwrite")
    tx.objectStore(META).put(value, key)
    await done(tx)
  }
}
