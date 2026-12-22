import { Schema } from "effect"

/**
 * What one account may hold. Generous for a person writing a blog (a few hundred posts, a few
 * thousand blocks, posts of ~300 blocks) and small enough that one account can't fill the server.
 */
export const MAX_POSTS_PER_ACCOUNT = 2000
/** Inbox notes. */
export const MAX_FRAGMENTS_PER_ACCOUNT = 2000
/** One post as stored (all blocks and versions, as JSON). A 300-block post is well under 1 MiB. */
export const MAX_POST_BYTES = 4 * 1024 * 1024
/** All of one account's posts together. */
export const MAX_ACCOUNT_BYTES = 64 * 1024 * 1024
/** One block as JSON, versions, marks and attrs included. Text alone is capped by MAX_BLOCK_CHARS. */
export const MAX_BLOCK_BYTES = 400_000
/** How many earlier published versions of a post are kept (the live one included). */
export const MAX_REVISIONS_PER_POST = 10
/** Pictures (both sizes) one account may keep, and a new account (see NEW_ACCOUNT_DAYS). Everyone is free; there's no paid plan yet. */
export const MAX_IMAGE_STORAGE_BYTES = 1024 * 1024 * 1024
export const NEW_ACCOUNT_IMAGE_STORAGE_BYTES = 100 * 1024 * 1024
/** Ids an account can hold at all, so tiny files can't make records without end. */
export const MAX_IMAGES_PER_ACCOUNT = 10_000

/** Which limit was hit, so the app can say something specific. */
export const QuotaKind = Schema.Literals(["posts", "post-size", "storage", "fragments", "images"])
export type QuotaKind = typeof QuotaKind.Type

/** The account is full: nothing was saved. Retrying the same request will not help until something is deleted. */
export class QuotaExceeded extends Schema.TaggedError<QuotaExceeded>()(
  "QuotaExceeded",
  { kind: QuotaKind, limit: Schema.Number, message: Schema.String },
  { httpApiStatus: 413 }
) {}

const mib = (n: number) => `${Math.round(n / (1024 * 1024))} MB`
export const quotaMessage = (kind: QuotaKind): { readonly limit: number; readonly message: string } => {
  switch (kind) {
    case "posts": return { limit: MAX_POSTS_PER_ACCOUNT, message: `An account can hold up to ${MAX_POSTS_PER_ACCOUNT} posts. Delete some you no longer need to start another.` }
    case "fragments": return { limit: MAX_FRAGMENTS_PER_ACCOUNT, message: `The inbox holds up to ${MAX_FRAGMENTS_PER_ACCOUNT} notes. Clear some you've used to add more.` }
    case "post-size": return { limit: MAX_POST_BYTES, message: `This post has reached the size limit (${mib(MAX_POST_BYTES)}). Split it into two posts.` }
    case "images": return { limit: MAX_IMAGE_STORAGE_BYTES, message: "You've used all your space for pictures." }
    case "storage": return { limit: MAX_ACCOUNT_BYTES, message: `Your account has reached its storage limit (${mib(MAX_ACCOUNT_BYTES)}). Delete posts you no longer need.` }
  }
}
export const quotaExceeded = (kind: QuotaKind) => new QuotaExceeded({ kind, ...quotaMessage(kind) })

/** Too many requests from one account for now (not about what it stores). */
export class SlowDown extends Schema.TaggedError<SlowDown>()(
  "SlowDown",
  { retryAfterSeconds: Schema.Number, message: Schema.String },
  { httpApiStatus: 429 }
) {}
