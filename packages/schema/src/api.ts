import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api"
import { AuthApi, Authentication, TokensApi } from "./auth.ts"
import { Block } from "./content.ts"
import { PostNotFound } from "./posts.ts"
import { FragmentsApi } from "./fragments.ts"
import { PublishingApi } from "./publishing.ts"
import { Tags } from "./tags.ts"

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

/** What the posts list shows. */
export const PostSummary = Schema.Struct({
  postId: Schema.String,
  title: Schema.String,
  /** Derived from the title by the server, unique among posts. */
  slug: Schema.String,
  /** First words of the post, for the list. */
  excerpt: Schema.String,
  /** Normalized (see tags.ts), in the writer's order. */
  tags: Tags,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  /** Goes up by one on every change: how devices tell whether they have the latest. */
  version: Schema.Number
})
export type PostSummary = typeof PostSummary.Type

export const PostDraft = Schema.Struct({
  ...PostSummary.fields,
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
  /** New title, when it changed. Last write wins: titles are short and rarely edited on two devices at once. */
  title: Schema.optional(Schema.String),
  /** New tags, when they changed. Last write wins, like the title. The server normalizes them. */
  tags: Schema.optional(Tags),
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

export const SyncResponse = Schema.Struct({ results: Schema.Array(OpResult), post: PostSummary })
export type SyncResponse = typeof SyncResponse.Type


export class SystemApi extends HttpApiGroup.make("system", { topLevel: true }).add(
  HttpApiEndpoint.get("status", "/status", { success: ServerStatus })
) {}

export class PostsApi extends HttpApiGroup.make("posts")
  .add(
    HttpApiEndpoint.get("list", "/", {
      success: Schema.Array(PostSummary)
    }),
    HttpApiEndpoint.get("get", "/:postId", {
      params: { postId: Schema.String },
      success: PostDraft,
      error: PostNotFound
    }),
    HttpApiEndpoint.post("sync", "/:postId/sync", {
      params: { postId: Schema.String },
      payload: SyncRequest,
      success: SyncResponse,
      /** The id belongs to someone else's post. */
      error: PostNotFound
    }),
    HttpApiEndpoint.delete("remove", "/:postId", {
      params: { postId: Schema.String },
      success: HttpApiSchema.NoContent
    })
  )
  .middleware(Authentication)
  .prefix("/posts")
{}

/** The writer <-> API contract, shared by server handlers and the typed client. */
export class PocketPressApi extends HttpApi.make("pocketpress").add(SystemApi).add(AuthApi).add(TokensApi).add(PostsApi).add(FragmentsApi).add(PublishingApi).prefix("/api") {}
