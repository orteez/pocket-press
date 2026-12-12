import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api"
import { Block } from "./content.ts"

/**
 * Which store the server is using. "memory" is for testing only: everything is lost when
 * the server restarts, and the writer app shows a warning banner.
 */
export const StorageKind = Schema.Literals(["memory", "postgres"])
export type StorageKind = typeof StorageKind.Type

export const ServerStatus = Schema.Struct({
  storage: StorageKind,
  startedAt: Schema.String
})
export type ServerStatus = typeof ServerStatus.Type

export const PostDraft = Schema.Struct({
  postId: Schema.String,
  /** Blocks in document order, with server revs. */
  blocks: Schema.Array(Block)
})
export type PostDraft = typeof PostDraft.Type

/** One changed block. Mirrors `BlockOp` in sync.ts; `baseRev` is the server rev the client last saw. */
export const BlockOpPayload = Schema.Struct({
  opId: Schema.String,
  blockId: Schema.String,
  baseRev: Schema.Number,
  block: Block
})

export const SyncRequest = Schema.Struct({
  /** Every block id in document order; blocks missing from it are deleted. */
  order: Schema.Array(Schema.String),
  /** Changed blocks only. */
  ops: Schema.Array(BlockOpPayload)
})
export type SyncRequest = typeof SyncRequest.Type

export const OpResult = Schema.Struct({
  opId: Schema.String,
  status: Schema.Literals(["Accepted", "Conflict", "Unchanged"]),
  /** The block as stored on the server after the op. */
  block: Block
})
export type OpResult = typeof OpResult.Type

export const SyncResponse = Schema.Struct({ results: Schema.Array(OpResult) })
export type SyncResponse = typeof SyncResponse.Type

export class PostNotFound extends Schema.TaggedError<PostNotFound>()(
  "PostNotFound",
  { postId: Schema.String },
  { httpApiStatus: 404 }
) {}

export class SystemApi extends HttpApiGroup.make("system", { topLevel: true }).add(
  HttpApiEndpoint.get("status", "/status", { success: ServerStatus })
) {}

export class PostsApi extends HttpApiGroup.make("posts")
  .add(
    HttpApiEndpoint.get("get", "/:postId", {
      params: { postId: Schema.String },
      success: PostDraft,
      error: PostNotFound
    }),
    HttpApiEndpoint.post("sync", "/:postId/sync", {
      params: { postId: Schema.String },
      payload: SyncRequest,
      success: SyncResponse
    })
  )
  .prefix("/posts")
{}

/** The writer <-> API contract, shared by server handlers and the typed client. */
export class PocketPressApi extends HttpApi.make("pocketpress").add(SystemApi).add(PostsApi).prefix("/api") {}
