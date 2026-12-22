import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api"
import { AccountApi } from "./account.ts"
import { AiApi } from "./ai.ts"
import { AdminApi, AuthApi, Authentication, SettingsApi, SignUpMode, TokensApi } from "./auth.ts"
import { Block } from "./content.ts"
import { DevApi } from "./dev.ts"
import { PostNotFound } from "./posts.ts"
import { FragmentsApi } from "./fragments.ts"
import { PasskeysApi } from "./passkeys.ts"
import { ImagesApi } from "./images.ts"
import { MAX_BLOCK_BYTES, QuotaExceeded } from "./limits.ts"
import { PublishingApi } from "./publishing.ts"
import { SubscribersApi } from "./subscribers.ts"
import { Tags } from "./tags.ts"
import { StatsApi } from "./stats.ts"

/**
 * Which store the server is using. "memory" is for testing only: everything is lost when
 * the server restarts, and the writer app shows a warning banner.
 */
export const StorageKind = Schema.Literals(["memory", "postgres"])
export type StorageKind = typeof StorageKind.Type

export const ServerStatus = Schema.Struct({
  storage: StorageKind,
  startedAt: Schema.String,
  /** Social sign-in providers this server has set up. */
  signIn: Schema.Array(Schema.Literals(["google", "apple"])),
  /** Who may create an account here. */
  signUps: SignUpMode,
  /** Passkeys work at this address (see docs/deploying.md, PUBLIC_URL). */
  passkeys: Schema.optional(Schema.Boolean),
  /** This server can give AI writing help. Without it the app shows nothing about it. */
  ai: Schema.optional(Schema.Boolean),
  /** This server keeps pictures, at this address (see imageUrl). Without it the app offers no way to add one. */
  images: Schema.optional(Schema.String),
  /** Present (and true) while this server can't send email. About the service, never about an address. */
  emailFailing: Schema.optional(Schema.Boolean),
  /** Local-testing shortcuts (one-tap sign-in, sample posts) are on. Never on a real server. */
  devTools: Schema.optional(Schema.Boolean)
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
  /** Put away by the writer: hidden from the main list, still theirs. Absent means not archived. */
  archived: Schema.optional(Schema.Boolean),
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

/**
 * Size limits on one sync request. Generous for a person writing a blog post; they stop a
 * client (or a stray assistant) from filling the server with one request.
 */
export const MAX_TITLE_LENGTH = 300
export const MAX_POST_BLOCKS = 2000
export const MAX_OPS_PER_SYNC = 500
export const MAX_ID_LENGTH = 128
/** Characters of text across all of one block's versions. */
export const MAX_BLOCK_CHARS = 100_000

const Id = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(MAX_ID_LENGTH))

/** Block attrs are small settings (a heading level, an image's address): shallow and short, never a document. */
const attrsTooDeep = (v: unknown, depth = 0): boolean => {
  if (typeof v !== "object" || v === null) return false
  if (depth >= 4) return true
  for (const x of Array.isArray(v) ? v : Object.values(v)) if (attrsTooDeep(x, depth + 1)) return true
  return false
}

const blockProblem = (op: { blockId: string; block: Block }): string | undefined => {
  if (op.block.id !== op.blockId) return "The block's id doesn't match the op's blockId"
  if (!op.block.variants.some((v) => v.id === op.block.activeId)) return "The active version isn't one of the block's versions"
  let chars = 0
  for (const v of op.block.variants) for (const run of v.content) chars += run.text.length
  if (chars > MAX_BLOCK_CHARS) return `A block holds at most ${MAX_BLOCK_CHARS} characters`
  if (attrsTooDeep(op.block.attrs)) return "The block's settings are nested too deeply"
  // Marks, ids and attrs cost bytes too: bound the whole block, so a block can't hide megabytes outside its text.
  return JSON.stringify(op.block).length > MAX_BLOCK_BYTES ? "The block is too large" : undefined
}

/** One changed block. Mirrors `BlockOp` in sync.ts; `baseRev` is the server rev the client last saw. */
export const BlockOpPayload = Schema.Struct({
  opId: Id,
  blockId: Id,
  baseRev: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  block: Block
}).check(Schema.makeFilter(blockProblem))

export const SyncRequest = Schema.Struct({
  /** New title, when it changed. Last write wins: titles are short and rarely edited on two devices at once. */
  title: Schema.optional(Schema.String.check(Schema.isMaxLength(MAX_TITLE_LENGTH))),
  /** New tags, when they changed. Last write wins, like the title. The server normalizes them. */
  tags: Schema.optional(Tags),
  /** Archived or brought back, when it changed. Last write wins, like the title. */
  archived: Schema.optional(Schema.Boolean),
  /** Every block id in document order; blocks missing from it are deleted. */
  order: Schema.Array(Id).check(Schema.isMaxLength(MAX_POST_BLOCKS)),
  /** Changed blocks only. */
  ops: Schema.Array(BlockOpPayload).check(Schema.isMaxLength(MAX_OPS_PER_SYNC))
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

const PostId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(MAX_ID_LENGTH))

export class PostsApi extends HttpApiGroup.make("posts")
  .add(
    HttpApiEndpoint.get("list", "/", {
      success: Schema.Array(PostSummary)
    }),
    HttpApiEndpoint.get("get", "/:postId", {
      params: { postId: PostId },
      success: PostDraft,
      error: PostNotFound
    }),
    HttpApiEndpoint.post("sync", "/:postId/sync", {
      params: { postId: PostId },
      payload: SyncRequest,
      success: SyncResponse,
      /** PostNotFound: the id belongs to someone else's post. QuotaExceeded: the account (or this post) is full. */
      error: [PostNotFound, QuotaExceeded]
    }),
    HttpApiEndpoint.delete("remove", "/:postId", {
      params: { postId: PostId },
      success: HttpApiSchema.NoContent
    })
  )
  .middleware(Authentication)
  .prefix("/posts")
{}

/** The writer <-> API contract, shared by server handlers and the typed client. */
export class PocketPressApi extends HttpApi.make("pocketpress").add(SystemApi).add(AuthApi).add(TokensApi).add(SettingsApi).add(AccountApi).add(PasskeysApi).add(AdminApi).add(PostsApi).add(FragmentsApi).add(PublishingApi).add(SubscribersApi).add(StatsApi).add(AiApi).add(ImagesApi).add(DevApi).prefix("/api") {}
