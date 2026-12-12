import {
  applyBlockOp, type Block, type OpResult, type PostDraft, type StorageKind, type SyncRequest
} from "@pocketpress/schema"
import { Config, Context, Effect, Layer, Option } from "effect"

export interface PostStoreShape {
  readonly kind: StorageKind
  readonly get: (postId: string) => Effect.Effect<Option.Option<PostDraft>>
  /** Apply a batch of block ops with the per-block conflict rule; idempotent per opId. */
  readonly sync: (postId: string, request: SyncRequest) => Effect.Effect<ReadonlyArray<OpResult>>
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
    interface Entry {
      blocks: Map<string, Block>
      order: Array<string>
      /** opId -> result, so a retried batch returns what it returned the first time. */
      seen: Map<string, OpResult>
    }
    const posts = new Map<string, Entry>()

    const draft = (postId: string, e: Entry): PostDraft => ({
      postId,
      blocks: e.order.flatMap((id) => {
        const b = e.blocks.get(id)
        return b ? [b] : []
      })
    })

    return PostStore.of({
      kind: "memory",
      get: (postId) =>
        Effect.sync(() => {
          const e = posts.get(postId)
          return e ? Option.some(draft(postId, e)) : Option.none()
        }),
      sync: (postId, request) =>
        Effect.sync(() => {
          let e = posts.get(postId)
          if (!e) {
            e = { blocks: new Map(), order: [], seen: new Map() }
            posts.set(postId, e)
          }
          const now = new Date().toISOString()
          const results: Array<OpResult> = []
          for (const op of request.ops) {
            const prior = e.seen.get(op.opId)
            if (prior) {
              results.push(prior)
              continue
            }
            const r = applyBlockOp(e.blocks.get(op.blockId), op, now)
            e.blocks.set(op.blockId, r.block)
            const result: OpResult = { opId: op.opId, status: r._tag, block: r.block }
            e.seen.set(op.opId, result)
            results.push(result)
          }
          // The client's order is authoritative; blocks it no longer lists are deleted.
          const keep = new Set(request.order)
          for (const id of e.blocks.keys()) if (!keep.has(id)) e.blocks.delete(id)
          e.order = request.order.filter((id) => e.blocks.has(id))
          return results
        })
    })
  })

  /**
   * Picks the store from the environment: Postgres when DATABASE_URL is set, otherwise the
   * in-memory store with a loud warning. The Postgres store isn't written yet, so setting
   * DATABASE_URL today stops the server instead of silently falling back.
   */
  static readonly layerFromEnv = Layer.unwrap(
    Effect.gen(function* () {
      const url = yield* Config.option(Config.Redacted("DATABASE_URL"))
      if (Option.isSome(url)) {
        return yield* Effect.die(
          new Error("DATABASE_URL is set, but the Postgres store isn't implemented yet. Unset it to run with the in-memory store.")
        )
      }
      yield* Effect.logWarning(
        "No DATABASE_URL: using the in-memory store. For testing only: every draft is lost when this process restarts."
      )
      return PostStore.layerMemory
    })
  )
}
