import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api"
import { Authentication } from "./auth.ts"
import { BlockType } from "./content.ts"
import { SlowDown } from "./limits.ts"

/**
 * AI writing help. The first piece is Editor's read (docs/adr/0001): the device sends the text on
 * screen, the model answers with notes about it, and nothing on the server or the post changes.
 */

/** Characters of title and text one request may hold. Past it the post is refused as too long, never cut. */
export const MAX_AI_CHARS = 60_000
export const MAX_READ_NOTES = 5

/** What a note is doing: asking, saying where it lost the reader, praising, or pointing at something to look at. */
export const ReadNoteKind = Schema.Literals(["question", "lost", "strongest", "repeats", "check"])
export type ReadNoteKind = typeof ReadNoteKind.Type

/** A note about one block. It never carries replacement text. */
export const ReadNote = Schema.Struct({
  kind: ReadNoteKind,
  blockId: Schema.String,
  /** Words copied from that block: the note is about them, and goes once they're gone. */
  quote: Schema.String,
  note: Schema.String
})
export type ReadNote = typeof ReadNote.Type

const Id = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128))

/** One block as it reads right now: the version in use only, list items on their own lines. */
export const ReadBlock = Schema.Struct({ id: Id, type: BlockType, text: Schema.String })
export type ReadBlock = typeof ReadBlock.Type

export const ReadRequest = Schema.Struct({
  postId: Id,
  title: Schema.String,
  /** The device sends the text: what's on screen may not have synced yet. */
  blocks: Schema.Array(ReadBlock).check(Schema.isMaxLength(2000))
})
export type ReadRequest = typeof ReadRequest.Type

export const ReadResponse = Schema.Struct({
  /** At most five. Empty means there was nothing to flag. */
  notes: Schema.Array(ReadNote),
  /** Reads left this month. */
  remaining: Schema.Number
})
export type ReadResponse = typeof ReadResponse.Type

export const AiAccount = Schema.Struct({
  /** The writer has agreed to their text going to the AI provider. */
  allowed: Schema.Boolean,
  limit: Schema.Number,
  remaining: Schema.Number
})
export type AiAccount = typeof AiAccount.Type

const message = { message: Schema.String }

/** This server has no AI, or the writer switched it off in Settings. */
export class AiOff extends Schema.TaggedError<AiOff>()("AiOff", message, { httpApiStatus: 403 }) {}
/** Nothing is sent to the provider until the writer has said yes. */
export class AiNotAllowed extends Schema.TaggedError<AiNotAllowed>()("AiNotAllowed", message, { httpApiStatus: 403 }) {}
export class AiQuotaUsed extends Schema.TaggedError<AiQuotaUsed>()("AiQuotaUsed", { limit: Schema.Number, ...message }, { httpApiStatus: 429 }) {}
/** The whole server has spent this month's AI budget. */
export class AiResting extends Schema.TaggedError<AiResting>()("AiResting", message, { httpApiStatus: 503 }) {}
export class AiRefused extends Schema.TaggedError<AiRefused>()("AiRefused", message, { httpApiStatus: 422 }) {}
/** The provider was down, slow, or answered with something unusable. Worth trying again. */
export class AiFailed extends Schema.TaggedError<AiFailed>()("AiFailed", message, { httpApiStatus: 502 }) {}
export class AiTooLong extends Schema.TaggedError<AiTooLong>()("AiTooLong", { limit: Schema.Number, ...message }, { httpApiStatus: 413 }) {}
export class AiNothingToRead extends Schema.TaggedError<AiNothingToRead>()("AiNothingToRead", message, { httpApiStatus: 422 }) {}

export class AiApi extends HttpApiGroup.make("ai")
  .add(
    HttpApiEndpoint.get("account", "/", { success: AiAccount, error: AiOff }),
    HttpApiEndpoint.post("allow", "/allow", { success: HttpApiSchema.NoContent, error: AiOff }),
    HttpApiEndpoint.post("read", "/read", {
      payload: ReadRequest,
      success: ReadResponse,
      error: [AiOff, AiNotAllowed, AiQuotaUsed, AiResting, AiRefused, AiFailed, AiTooLong, AiNothingToRead, SlowDown]
    })
  )
  .middleware(Authentication)
  .prefix("/ai")
{}
