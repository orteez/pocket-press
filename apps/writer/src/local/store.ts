import { newId, nowIso } from "@pocketpress/editor/ids"
import { blockKey, excerptOf, mergeBlocks, normalizeTags, sameTags, type Block, type Fragment, type PostDraft } from "@pocketpress/schema"
import { postProblem } from "./resilience.ts"
import { deleteDb, done, openDb, request } from "./idb.ts"
import { notesKey } from "./notes.ts"
import { lsRemove } from "../safeStorage.ts"

/** What this device last confirmed with the server for one post. */
export interface Synced {
  /** Server rev of each block. */
  readonly revs: Readonly<Record<string, number>>
  /** Canonical JSON of each block as last confirmed. Also the block order the server has. */
  readonly blocks: Readonly<Record<string, string>>
  readonly order: ReadonlyArray<string>
  readonly title: string | null
  /** Tags as last confirmed. Missing in records from before tags existed: none. */
  readonly tags?: ReadonlyArray<string> | null
  /** Archived as last confirmed. Missing in older records: not archived. */
  readonly archived?: boolean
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
  /** Normalized tags. Missing in records from before tags existed: none. */
  readonly tags?: ReadonlyArray<string>
  /** Put away: hidden from the main list. Missing in older records: not archived. */
  readonly archived?: boolean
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
  if (!sameTags(r.tags, r.synced.tags ?? undefined)) return true
  if ((r.archived ?? false) !== (r.synced.archived ?? false)) return true
  if (r.blocks.length !== r.synced.order.length) return true
  return r.blocks.some((b, i) => r.synced.order[i] !== b.id || r.synced.blocks[b.id] !== canonical(b))
}

/** The record as the server has it. */
export const fromServer = (post: PostDraft, serverEpoch: string | null): PostRecord => ({
  postId: post.postId,
  title: post.title,
  tags: post.tags,
  archived: post.archived ?? false,
  blocks: post.blocks,
  updatedAt: post.updatedAt,
  synced: {
    revs: Object.fromEntries(post.blocks.map((b) => [b.id, b.rev])),
    blocks: Object.fromEntries(post.blocks.map((b) => [b.id, canonical(b)])),
    order: post.blocks.map((b) => b.id),
    title: post.title,
    tags: post.tags,
    archived: post.archived ?? false,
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
  readonly tags: ReadonlyArray<string>
  readonly archived: boolean
  readonly updatedAt: string
  /** Has changes that haven't reached the server. */
  readonly unsynced: boolean
  /** Never reached the server. */
  readonly local: boolean
}

/** One inbox fragment on this device. */
export interface FragmentRecord extends Fragment {
  /** The `updatedAt` the server last confirmed, and which server process confirmed it. */
  readonly synced: { readonly updatedAt: string | null; readonly serverEpoch: string | null }
  /** Deleted here; the server delete hasn't gone through yet. */
  readonly deleted?: true
}

export const fragmentUnsynced = (f: FragmentRecord): boolean =>
  f.deleted === true || f.synced.serverEpoch === null || f.synced.updatedAt !== f.updatedAt

export const fragmentFromServer = (f: Fragment, serverEpoch: string): FragmentRecord => ({
  ...f, synced: { updatedAt: f.updatedAt, serverEpoch }
})

/** A paragraph block per non-empty line of a fragment. */
export const paragraphsOf = (text: string): Array<Block> =>
  text.split(/\n+/).map((line) => line.trim()).filter(Boolean).map((line) => {
    const vid = newId("v_")
    return { id: newId("b_"), type: "paragraph", variants: [{ id: vid, content: [{ text: line }], source: "human", createdAt: nowIso() }], activeId: vid, rev: 0 }
  })

/** The excerpt for the posts list: the prose, so a heading doesn't run into it. Headings only when there is nothing else. */
export const listExcerpt = (blocks: ReadonlyArray<Block>): string =>
  excerptOf(blocks.filter((b) => b.type !== "heading")) || excerptOf(blocks)

const safely = <T,>(f: () => T, fallback: T): T => {
  try {
    return f()
  } catch {
    return fallback
  }
}

const dbName = (account: string) => `pocketpress:${account}`
const POSTS = "posts"
const META = "meta"
const FRAGMENTS = "fragments"

/**
 * This account's drafts on this device, in IndexedDB. Survives closing the app; the sync
 * engine works from it. Each post is one record, and updates are read-modify-write in one
 * transaction, so the editor and the sync engine can't overwrite each other's changes.
 */
export class LocalStore {
  private listeners = new Set<(postIds: ReadonlyArray<string>) => void>()
  private fragmentListeners = new Set<() => void>()
  private constructor(private readonly db: IDBDatabase, readonly account: string) {}

  static async open(account: string): Promise<LocalStore> {
    const db = await openDb(dbName(account), 2, (db, from) => {
      if (from < 1) {
        db.createObjectStore(POSTS, { keyPath: "postId" })
        db.createObjectStore(META)
      }
      if (from < 2) db.createObjectStore(FRAGMENTS, { keyPath: "fragmentId" })
    })
    return new LocalStore(db, account)
  }

  /** Remove the account's data from this device (sign out). */
  static async destroy(account: string): Promise<void> {
    await Promise.all([deleteDb(dbName(account)), deleteDb(`pocketpress-images:${account}`)])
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
  /** Called whenever any fragment changed. */
  subscribeFragments(f: () => void): () => void {
    this.fragmentListeners.add(f)
    return () => this.fragmentListeners.delete(f)
  }
  private emitFragments() {
    for (const f of this.fragmentListeners) f()
  }

  async get(postId: string): Promise<PostRecord | undefined> {
    const r = await request(this.db.transaction(POSTS).objectStore(POSTS).get(postId)) as PostRecord | undefined
    return r?.deleted ? undefined : r
  }

  /** One record, tombstone included. For the sync engine (reading every record to find one is O(n) per post). */
  async getAny(postId: string): Promise<PostRecord | undefined> {
    return (await request(this.db.transaction(POSTS).objectStore(POSTS).get(postId))) as PostRecord | undefined
  }

  /** Every record, tombstones included. For the sync engine. */
  async all(): Promise<Array<PostRecord>> {
    return (await request(this.db.transaction(POSTS).objectStore(POSTS).getAll())) as Array<PostRecord>
  }

  async list(): Promise<Array<ListEntry>> {
    return (await this.all())
      .filter((r) => !r.deleted)
      .map((r) => {
        // A damaged or hostile record still gets a row (so it can be opened and deleted): never throw from here.
        const bad = postProblem(r) !== null
        return {
          postId: r.postId, title: String(r.title ?? "").slice(0, 300), excerpt: bad ? "" : safely(() => listExcerpt(r.blocks), ""), tags: Array.isArray(r.tags) ? r.tags.slice(0, 20) : [],
          archived: r.archived ?? false, updatedAt: String(r.updatedAt ?? ""),
          unsynced: bad ? false : safely(() => hasUnsyncedChanges(r), true), local: r.synced?.serverEpoch === null
        }
      })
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

  /** The writer changed the post's tags. Stored normalized, as the server will. */
  async saveTags(postId: string, tags: ReadonlyArray<string>): Promise<PostRecord | undefined> {
    const next = normalizeTags(tags)
    const stored = await this.update(postId, (r) =>
      !r || r.deleted || sameTags(r.tags, next) ? undefined : { ...r, tags: next, updatedAt: nowIso() }
    )
    return stored ?? undefined
  }

  /** Put a post away (or bring it back). Synced to the server and other devices. */
  async setArchived(postId: string, archived: boolean): Promise<void> {
    await this.update(postId, (r) => (!r || r.deleted || (r.archived ?? false) === archived ? undefined : { ...r, archived, updatedAt: nowIso() }))
  }

  /** Delete on this device; leaves a tombstone until the server confirms. */
  async remove(postId: string): Promise<void> {
    lsRemove(notesKey(this.account, postId)) // its Editor's read notes quote it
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

  // ---- Fragments (the inbox) ----

  /** Every fragment record, tombstones included. For the sync engine. */
  async allFragments(): Promise<Array<FragmentRecord>> {
    return (await request(this.db.transaction(FRAGMENTS).objectStore(FRAGMENTS).getAll())) as Array<FragmentRecord>
  }

  /** The fragments the writer sees, newest first. */
  async fragments(): Promise<Array<FragmentRecord>> {
    return (await this.allFragments()).filter((f) => !f.deleted).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  async getFragment(fragmentId: string): Promise<FragmentRecord | undefined> {
    const r = (await request(this.db.transaction(FRAGMENTS).objectStore(FRAGMENTS).get(fragmentId))) as FragmentRecord | undefined
    return r?.deleted ? undefined : r
  }

  /** Atomically change one fragment, like `update` for posts. */
  async updateFragment(
    fragmentId: string,
    f: (r: FragmentRecord | undefined) => FragmentRecord | null | undefined
  ): Promise<FragmentRecord | null | undefined> {
    const tx = this.db.transaction(FRAGMENTS, "readwrite")
    const store = tx.objectStore(FRAGMENTS)
    const next = f((await request(store.get(fragmentId))) as FragmentRecord | undefined)
    if (next === null) store.delete(fragmentId)
    else if (next !== undefined) store.put(next)
    await done(tx)
    if (next !== undefined) this.emitFragments()
    return next
  }

  /** The writer typed into a fragment: create it on the first keystroke, update it after. */
  async saveFragment(fragmentId: string, text: string): Promise<void> {
    const now = nowIso()
    await this.updateFragment(fragmentId, (r) => {
      if (!r) return { fragmentId, text, createdAt: now, updatedAt: now, usedIn: null, synced: { updatedAt: null, serverEpoch: null } }
      if (r.deleted || r.text === text) return undefined
      return { ...r, text, updatedAt: now }
    })
  }

  /** Delete on this device; leaves a tombstone until the server confirms. */
  async removeFragment(fragmentId: string): Promise<void> {
    await this.updateFragment(fragmentId, (r) => (!r ? undefined : r.synced.serverEpoch === null ? null : { ...r, deleted: true }))
  }

  /**
   * Start a post from fragments, oldest first, one paragraph per line, and mark them used so
   * they leave the inbox. One transaction: either both happen or neither.
   */
  async startPostFromFragments(fragmentIds: ReadonlyArray<string>): Promise<string> {
    const postId = newId("p_")
    const now = nowIso()
    const tx = this.db.transaction([POSTS, FRAGMENTS], "readwrite")
    const store = tx.objectStore(FRAGMENTS)
    const picked: Array<FragmentRecord> = []
    for (const id of fragmentIds) {
      const f = (await request(store.get(id))) as FragmentRecord | undefined
      if (f && !f.deleted) picked.push(f)
    }
    picked.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    const blocks = picked.flatMap((f) => paragraphsOf(f.text))
    tx.objectStore(POSTS).put({ postId, title: "", blocks: blocks.length > 0 ? blocks : [emptyParagraph()], updatedAt: now, synced: neverSynced } satisfies PostRecord)
    for (const f of picked) store.put({ ...f, usedIn: postId, updatedAt: now })
    await done(tx)
    this.emit([postId])
    this.emitFragments()
    return postId
  }
}
