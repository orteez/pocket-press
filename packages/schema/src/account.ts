import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api"
import { Authentication } from "./auth.ts"
import { SlowDown } from "./limits.ts"
import { Subscriber } from "./subscribers.ts"
import { WrongConfirmation } from "./compliance.ts"

/** Everything the service holds about one person, as one downloadable file. */
export const AccountExport = Schema.Struct({
  exportedAt: Schema.String,
  account: Schema.Struct({ email: Schema.String, createdAt: Schema.String }),
  settings: Schema.Unknown,
  blog: Schema.NullOr(Schema.Unknown),
  series: Schema.Array(Schema.Unknown),
  /** Every post, drafts and archived included, with all its blocks and their versions. */
  posts: Schema.Array(Schema.Unknown),
  /** What is live on the blog now, with each published revision. */
  published: Schema.Array(Schema.Unknown),
  fragments: Schema.Array(Schema.Unknown),
  /** Assistant tokens by name (the secrets are never stored in a readable form). */
  assistantTokens: Schema.Array(Schema.Unknown),
  /** Apps the writer let connect: name, address, what they may do and when. No secrets. */
  assistantConnections: Schema.optional(Schema.Array(Schema.Unknown)),
  /** Passkeys, by name only. */
  passkeys: Schema.Array(Schema.String),
  /** When AI help was allowed, and how much of it was used this month. No text is kept. */
  ai: Schema.optional(Schema.Struct({ allowedAt: Schema.NullOr(Schema.String), readsThisMonth: Schema.Number })),
  /** Views of your posts by day and source site. Nothing about who read them is kept. */
  readerCounts: Schema.optional(Schema.Array(Schema.Unknown)),
  /** Set when mail to this address bounced or was reported as spam, so we stopped sending it. */
  emailStopped: Schema.optional(Schema.NullOr(Schema.Struct({ reason: Schema.String, at: Schema.String }))),
  /** The blog's confirmed readers, and how many sign-ups are still unconfirmed. */
  subscribers: Schema.optional(Schema.Array(Subscriber)),
  pendingSubscribers: Schema.optional(Schema.Number),
  /** The lists this account's own address is on, by the blog's address name. */
  subscriptions: Schema.optional(Schema.Array(Schema.Struct({ blog: Schema.String, subscriber: Subscriber })))
})
export type AccountExport = typeof AccountExport.Type

export class AccountApi extends HttpApiGroup.make("account")
  .add(
    HttpApiEndpoint.get("export", "/export", { success: AccountExport, error: SlowDown }),
    HttpApiEndpoint.post("delete", "/delete", {
      payload: Schema.Struct({ confirm: Schema.String }),
      success: HttpApiSchema.NoContent,
      error: WrongConfirmation
    })
  )
  .middleware(Authentication)
  .prefix("/account")
{}
