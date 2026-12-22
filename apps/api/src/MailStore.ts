import { Context, Effect, Layer, Option } from "effect"
import { normalizeEmail } from "./Accounts.ts"

/** Why an address isn't mailed: messages to it bounced for good, or its owner reported one as spam. */
export type MailBlockReason = "bounce" | "complaint"
export interface MailBlock {
  readonly reason: MailBlockReason
  readonly at: string
}

export interface MailStoreShape {
  readonly blockOf: (email: string) => Effect.Effect<Option.Option<MailBlock>>
  /** Safe to repeat. A complaint replaces a bounce, never the other way round: a bounce can be cleared by asking for a link. */
  readonly block: (email: string, reason: MailBlockReason) => Effect.Effect<void>
  /** The owner asked for mail again: forget a bounce. A complaint stays. */
  readonly clearBounce: (email: string) => Effect.Effect<void>
  /** The account is going: drop everything about the address. */
  readonly forget: (email: string) => Effect.Effect<void>
}

/** Addresses account mail must not go to, as Postmark reported them (see postmarkWebhook.ts). */
export class MailStore extends Context.Service<MailStore, MailStoreShape>()("pocketpress/MailStore") {
  static readonly layerMemory = Layer.sync(MailStore, () => {
    const blocks = new Map<string, MailBlock>()
    return MailStore.of({
      blockOf: (email) => Effect.sync(() => Option.fromUndefinedOr(blocks.get(normalizeEmail(email)))),
      block: (rawEmail, reason) => Effect.sync(() => {
        const email = normalizeEmail(rawEmail)
        const before = blocks.get(email)
        if (before === undefined || (before.reason === "bounce" && reason === "complaint")) blocks.set(email, { reason, at: new Date().toISOString() })
      }),
      clearBounce: (email) => Effect.sync(() => {
        if (blocks.get(normalizeEmail(email))?.reason === "bounce") blocks.delete(normalizeEmail(email))
      }),
      forget: (email) => Effect.sync(() => void blocks.delete(normalizeEmail(email)))
    })
  })
}
