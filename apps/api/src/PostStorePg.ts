import { excerptOf, PostNotFound, slugify, uniqueSlug, type Block, type OpResult } from "@pocketpress/schema"
import { Effect, Layer, Option } from "effect"
import { Db, type Query } from "./Db.ts"
import { makeKeyedGate } from "./overload.ts"
import { applyUpdate, BlockMoved, blocksOf, draftOf, newEntry, PostStore, quotaProblem, summaryOf, type Entry, type StoreUpdate } from "./PostStore.ts"

const toEntry = (r: Record<string, any>): Entry => ({
  ownerId: r.owner_id, title: r.title, tags: r.tags, archived: r.archived, slug: r.slug, createdAt: r.created_at, updatedAt: r.updated_at,
  version: r.version, bytes: r.bytes, blocks: new Map(Object.entries(r.blocks as Record<string, Block>)), order: r.block_order,
  // An array of [opId, result] in the order they arrived (jsonb objects don't keep key order,
  // and the oldest is what gets dropped). Older rows hold an object; read those as they come.
  seen: new Map(Array.isArray(r.seen) ? (r.seen as Array<[string, OpResult]>) : Object.entries(r.seen as Record<string, OpResult>))
})

const save = (q: Query, postId: string, e: Entry) =>
  q(
    `insert into posts (post_id, owner_id, title, slug, excerpt, tags, archived, created_at, updated_at, version, blocks, block_order, seen, bytes)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
     on conflict (post_id) do update set title=$3, slug=$4, excerpt=$5, tags=$6, archived=$7, updated_at=$9, version=$10, blocks=$11, block_order=$12, seen=$13, bytes=$14`,
    [
      postId, e.ownerId, e.title, e.slug, excerptOf(blocksOf(e)), JSON.stringify(e.tags), e.archived, e.createdAt, e.updatedAt, e.version,
      JSON.stringify(Object.fromEntries(e.blocks)), JSON.stringify(e.order), JSON.stringify([...e.seen]), e.bytes
    ]
  )

/** Drafts in Postgres. Same rules as the in-memory store (they share `applyUpdate`); one writer per owner at a time. */
export const postStorePg = Layer.effect(
  PostStore,
  Effect.gen(function* () {
    const db = yield* Db
    // One writer per owner holds the owner's advisory lock inside a transaction, and each waiting
    // sync would hold a pool connection while it waited: a handful of concurrent syncs from one
    // account could use up the whole pool. Queue them here, before taking a connection, and turn
    // away an account that has 50 waiting already (429; the HTTP layer admits far fewer).
    const perOwner = makeKeyedGate(1, 50, "syncs for one account")

    /** Apply an update inside a transaction, after taking this owner's lock: syncs for one writer queue up, as in memory. */
    const apply = (ownerId: string, postId: string, request: StoreUpdate, strict: boolean) =>
      perOwner(ownerId, db.tx((q) =>
        Effect.gen(function* () {
          yield* q("select pg_advisory_xact_lock(hashtext($1))", [ownerId])
          const now = new Date().toISOString()
          const rows = yield* q("select * from posts where post_id = $1", [postId])
          if (rows[0] && rows[0].owner_id !== ownerId) return yield* new PostNotFound({ postId })
          if (strict && !rows[0]) return yield* new PostNotFound({ postId })
          const slugFor = (title: string) =>
            Effect.map(q("select slug from posts where owner_id = $1 and post_id <> $2", [ownerId, postId]), (r) =>
              uniqueSlug(slugify(title), new Set(r.map((x) => x.slug as string))))
          const e = rows[0] ? toEntry(rows[0]) : newEntry(ownerId, request.title ?? "", yield* slugFor(request.title ?? ""), now)
          const held = (yield* q("select count(*)::int as posts, coalesce(sum(bytes), 0)::float8 as bytes from posts where owner_id = $1 and post_id <> $2", [ownerId, postId]))[0]!
          const problem = quotaProblem(rows[0] ? toEntry(rows[0]) : undefined, { posts: held.posts, bytes: held.bytes }, request.ops)
          if (problem) return yield* problem
          if (strict) {
            const moved = request.ops.find((op) => (e.blocks.get(op.blockId)?.rev ?? 0) !== op.baseRev)
            if (moved) return yield* new BlockMoved({ blockId: moved.blockId })
          }
          // applyUpdate is synchronous; look up the slug it may need first (only when the title changes).
          const newSlug = request.title !== undefined && request.title !== e.title ? yield* slugFor(request.title) : e.slug
          const results = applyUpdate(e, request, now, () => newSlug)
          yield* save(q, postId, e)
          return { results, post: summaryOf(postId, e) }
        })
      ))

    return PostStore.of({
      kind: "postgres",
      list: (ownerId) =>
        Effect.map(
          db.query(
            `select post_id, title, slug, excerpt, tags, archived, created_at, updated_at, version from posts where owner_id = $1 order by updated_at desc`,
            [ownerId]
          ),
          (rows) => rows.map((r) => ({
            postId: r.post_id as string, title: r.title as string, slug: r.slug as string, excerpt: r.excerpt as string, tags: r.tags as ReadonlyArray<string>,
            ...(r.archived ? { archived: true } : {}), createdAt: r.created_at as string, updatedAt: r.updated_at as string, version: r.version as number
          }))
        ),
      get: (ownerId, postId) =>
        Effect.map(db.query("select * from posts where post_id = $1 and owner_id = $2", [postId, ownerId]), (rows) =>
          rows[0] ? Option.some(draftOf(postId, toEntry(rows[0]))) : Option.none()),
      purge: (ownerId) => Effect.asVoid(db.query("delete from posts where owner_id = $1", [ownerId])),
      remove: (ownerId, postId) => Effect.asVoid(db.query("delete from posts where post_id = $1 and owner_id = $2", [postId, ownerId])),
      // Only the strict (assistant) path can fail with BlockMoved.
      sync: (ownerId, postId, request) => apply(ownerId, postId, request, false).pipe(Effect.catchTag("BlockMoved", Effect.die)),
      updateBlocks: (ownerId, postId, ops) => apply(ownerId, postId, { ops }, true)
    })
  })
)
