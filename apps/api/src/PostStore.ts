import {
  MAX_ACCOUNT_BYTES, MAX_POST_BYTES, MAX_POSTS_PER_ACCOUNT, quotaExceeded, type QuotaExceeded,
  applyBlockOp, excerptOf, normalizeTags, sameTags, slugify, uniqueSlug,
  PostNotFound, type Block, type OpResult, type PostDraft, type PostSummary, type StorageKind, type SyncRequest
} from "@pocketpress/schema"
import { Context, Data, Effect, Layer, Option } from "effect"

/**
 * A device sync (title, full order, changed blocks), or a narrower server-side update: without
 * `order`, block order is left alone and the ops may only touch existing or appended blocks.
 */
export interface StoreUpdate {
  readonly title?: string | undefined
  readonly tags?: ReadonlyArray<string> | undefined
  readonly archived?: boolean | undefined
  readonly order?: ReadonlyArray<string> | undefined
  readonly ops: SyncRequest["ops"]
}

/** How many recent op ids each post remembers to make retries idempotent. */
export const SEEN_OPS_PER_POST = 1000

/** Op results one post remembers are also capped by size: each holds a whole block, and blocks can be large. */
export const SEEN_OPS_BYTES_PER_POST = 1024 * 1024

/** What a post (or ops) cost, as the JSON the stores keep. */
export const jsonBytes = (value: unknown): number => JSON.stringify(value).length
const resultBytes = new WeakMap<object, number>()
const sizeOfResult = (r: OpResult) => {
  let n = resultBytes.get(r)
  if (n === undefined) resultBytes.set(r, (n = jsonBytes(r)))
  return n
}

/** A strict update found a block changed since the caller read it; nothing was written. */
export class BlockMoved extends Data.TaggedError("BlockMoved")<{ readonly blockId: string }> {}

/** One post as the stores hold it. */
export interface Entry {
  ownerId: string
  title: string
  tags: ReadonlyArray<string>
  archived: boolean
  slug: string
  createdAt: string
  updatedAt: string
  version: number
  blocks: Map<string, Block>
  order: Array<string>
  /** The blocks' size as stored (JSON characters): what the per-post and per-account limits count. */
  bytes: number
  /** opId -> result, so a retried batch returns what it returned the first time. */
  seen: Map<string, OpResult>
}

export const newEntry = (ownerId: string, title: string, slug: string, now: string): Entry => ({
  ownerId, title, tags: [], archived: false, slug, createdAt: now, updatedAt: now, version: 0, bytes: 2, blocks: new Map(), order: [], seen: new Map()
})

/** What the account already holds, besides the post being written. */
export interface Holdings {
  readonly posts: number
  readonly bytes: number
}

/**
 * Whether this update fits the account's limits; nothing has been written yet. Limits only turn
 * away updates that make things bigger: deleting or shrinking always goes through, so a full
 * account can always make room. Growth is the new size of each op's block minus the old one.
 */
export const quotaProblem = (existing: Entry | undefined, others: Holdings, ops: SyncRequest["ops"]): QuotaExceeded | undefined => {
  if (!existing && others.posts >= MAX_POSTS_PER_ACCOUNT) return quotaExceeded("posts")
  let growth = 0
  for (const op of ops) {
    const before = existing?.blocks.get(op.blockId)
    growth += Math.max(0, jsonBytes(op.block) - (before ? jsonBytes(before) : 0))
  }
  if (growth === 0) return undefined
  if ((existing?.bytes ?? 0) + growth > MAX_POST_BYTES) return quotaExceeded("post-size")
  if (others.bytes + (existing?.bytes ?? 0) + growth > MAX_ACCOUNT_BYTES) return quotaExceeded("storage")
  return undefined
}

export const blocksOf = (e: Entry): Array<Block> =>
  e.order.flatMap((id) => {
    const b = e.blocks.get(id)
    return b ? [b] : []
  })
export const summaryOf = (postId: string, e: Entry): PostSummary => ({
  postId, title: e.title, slug: e.slug, excerpt: excerptOf(blocksOf(e)), tags: e.tags, ...(e.archived ? { archived: true } : {}), createdAt: e.createdAt, updatedAt: e.updatedAt, version: e.version
})
export const draftOf = (postId: string, e: Entry): PostDraft => ({ ...summaryOf(postId, e), blocks: blocksOf(e) })

/**
 * Apply a sync or server-side update to a post, in place: the per-block conflict rule, tags,
 * archive flag, title (the draft slug follows it) and block order. Shared by every store so
 * they can't drift apart. Returns the per-op results.
 */
export const applyUpdate = (e: Entry, request: StoreUpdate, now: string, slugForTitle: (title: string) => string): Array<OpResult> => {
  let changed = false
  if (request.title !== undefined && request.title !== e.title) {
    e.title = request.title
    // The draft slug follows the title; a published post keeps the address it went out under (see Publishing).
    e.slug = slugForTitle(request.title)
    changed = true
  }
  if (request.tags !== undefined) {
    const tags = normalizeTags(request.tags)
    if (!sameTags(tags, e.tags)) {
      e.tags = tags
      changed = true
    }
  }
  if (request.archived !== undefined && request.archived !== e.archived) {
    e.archived = request.archived
    changed = true
  }
  const results: Array<OpResult> = []
  for (const op of request.ops) {
    const prior = e.seen.get(op.opId)
    if (prior) {
      results.push(prior)
      continue
    }
    const r = applyBlockOp(e.blocks.get(op.blockId), op, now)
    if (r._tag !== "Unchanged") changed = true
    e.blocks.set(op.blockId, r.block)
    const result: OpResult = { opId: op.opId, status: r._tag, block: r.block }
    e.seen.set(op.opId, result)
    // Retries come within seconds, so the recent ops are enough; don't keep every keystroke batch.
    if (e.seen.size > SEEN_OPS_PER_POST) e.seen.delete(e.seen.keys().next().value!)
    results.push(result)
  }
  // ...and not whole large blocks either: drop the oldest until what's kept fits its byte budget.
  let kept = 0
  for (const r of e.seen.values()) kept += sizeOfResult(r)
  for (const id of e.seen.keys()) {
    if (kept <= SEEN_OPS_BYTES_PER_POST || e.seen.size <= 1) break
    kept -= sizeOfResult(e.seen.get(id)!)
    e.seen.delete(id)
  }
  // A device's order is authoritative; blocks it no longer lists are deleted.
  // Without an order (server-side updates), new blocks go at the end.
  const asked = request.order ?? [...e.order, ...request.ops.map((o) => o.blockId).filter((id) => !e.order.includes(id))]
  const keep = new Set(asked)
  const requested = keep.size === asked.length ? asked : [...keep]
  for (const id of e.blocks.keys()) if (!keep.has(id)) e.blocks.delete(id)
  const order = requested.filter((id) => e.blocks.has(id))
  if (order.join("\n") !== e.order.join("\n")) changed = true
  e.order = order
  e.bytes = jsonBytes([...e.blocks.values()])
  if (changed) {
    e.updatedAt = now
    e.version++
  }
  return results
}

export interface PostStoreShape {
  readonly kind: StorageKind
  /** The owner's posts, most recently updated first. */
  readonly list: (ownerId: string) => Effect.Effect<ReadonlyArray<PostSummary>>
  /** None when the post doesn't exist or belongs to someone else. */
  readonly get: (ownerId: string, postId: string) => Effect.Effect<Option.Option<PostDraft>>
  /**
   * Apply a batch of block ops with the per-block conflict rule (idempotent per opId) and an
   * optional new title. Creates the post, owned by `ownerId`, on first sync. Someone else's
   * post id fails with PostNotFound, as if it didn't exist.
   */
  readonly sync: (
    ownerId: string,
    postId: string,
    request: StoreUpdate
  ) => Effect.Effect<{ results: ReadonlyArray<OpResult>; post: PostSummary }, PostNotFound | QuotaExceeded>
  /**
   * Compare-and-set for server-side writers (assistants): applies the ops only if every block is
   * still at the op's `baseRev`, else fails with BlockMoved and writes nothing. Never creates a
   * conflict version, so nobody else's text gets attributed to the writer. Order is left alone;
   * new blocks go at the end.
   */
  readonly updateBlocks: (
    ownerId: string,
    postId: string,
    ops: SyncRequest["ops"]
  ) => Effect.Effect<{ results: ReadonlyArray<OpResult>; post: PostSummary }, PostNotFound | BlockMoved | QuotaExceeded>
  /** Delete one of the owner's posts. Deleting a missing post (or someone else's) is a no-op. */
  readonly remove: (ownerId: string, postId: string) => Effect.Effect<void>
  /** Every post this owner has: the account is being deleted. */
  readonly purge: (ownerId: string) => Effect.Effect<void>
}

/**
 * Where drafts live. Everything above this interface is storage-agnostic, so the Postgres
 * implementation can replace the in-memory one without touching handlers or the client.
 */
export class PostStore extends Context.Service<PostStore, PostStoreShape>()("pocketpress/PostStore") {
  /**
   * In-memory store, for testing only: all data is lost when the process exits.
   * The writer shows a warning banner while the server reports `storage: "memory"`.
   */
  static readonly layerMemory = Layer.sync(PostStore, () => {
    const posts = new Map<string, Entry>()

    /** Slugs are unique per owner: each writer has their own blog. */
    const slugFor = (ownerId: string, postId: string, title: string) => {
      const taken = new Set<string>()
      for (const [id, other] of posts) if (id !== postId && other.ownerId === ownerId) taken.add(other.slug)
      return uniqueSlug(slugify(title), taken)
    }

    const apply = (ownerId: string, postId: string, request: StoreUpdate) =>
      Effect.suspend((): Effect.Effect<{ results: Array<OpResult>; post: PostSummary }, PostNotFound | QuotaExceeded> => {
        const now = new Date().toISOString()
        let e = posts.get(postId)
        if (e && e.ownerId !== ownerId) return Effect.fail(new PostNotFound({ postId }))
        let held = { posts: 0, bytes: 0 }
        for (const [id, o] of posts) if (o.ownerId === ownerId && id !== postId) held = { posts: held.posts + 1, bytes: held.bytes + o.bytes }
        const problem = quotaProblem(e, held, request.ops)
        if (problem) return Effect.fail(problem)
        if (!e) {
          e = newEntry(ownerId, request.title ?? "", slugFor(ownerId, postId, request.title ?? ""), now)
          posts.set(postId, e)
        }
        const results = applyUpdate(e, request, now, (title) => slugFor(ownerId, postId, title))
        return Effect.succeed({ results, post: summaryOf(postId, e) })
      })

    return PostStore.of({
      kind: "memory",
      list: (ownerId) => Effect.sync(() =>
        [...posts].filter(([, e]) => e.ownerId === ownerId).map(([id, e]) => summaryOf(id, e)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      ),
      remove: (ownerId, postId) => Effect.sync(() => {
        if (posts.get(postId)?.ownerId === ownerId) posts.delete(postId)
      }),
      purge: (ownerId) => Effect.sync(() => {
        for (const [id, e] of posts) if (e.ownerId === ownerId) posts.delete(id)
      }),
      get: (ownerId, postId) =>
        Effect.sync(() => {
          const e = posts.get(postId)
          return e && e.ownerId === ownerId ? Option.some(draftOf(postId, e)) : Option.none()
        }),
      updateBlocks: (ownerId, postId, ops) =>
        Effect.suspend((): ReturnType<PostStoreShape["updateBlocks"]> => {
          const e = posts.get(postId)
          if (!e || e.ownerId !== ownerId) return Effect.fail(new PostNotFound({ postId }))
          const moved = ops.find((op) => (e.blocks.get(op.blockId)?.rev ?? 0) !== op.baseRev)
          if (moved) return Effect.fail(new BlockMoved({ blockId: moved.blockId }))
          return apply(ownerId, postId, { ops })
        }),
      sync: (ownerId, postId, request) => apply(ownerId, postId, request)
    })
  })
}
