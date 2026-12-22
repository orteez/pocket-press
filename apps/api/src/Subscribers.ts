import { MAX_SUBSCRIBERS_PER_BLOG, type Subscriber } from "@pocketpress/schema"
import { Context, Effect, Layer, Option } from "effect"
import { createHash, randomBytes } from "node:crypto"

export type SubscriptionStatus = "pending" | "confirmed" | "unsubscribed"

/** One address on one writer's list. */
export interface Subscription {
  readonly userId: string
  readonly email: string
  readonly status: SubscriptionStatus
}

export interface SubscribersShape {
  /**
   * Someone typed this address into a blog's form. Keeps it as unconfirmed (one that unsubscribed
   * stays unsubscribed until confirmed) and gives the tokens to mail to it. None when there's
   * nothing to mail: it's already subscribed, or the list is full.
   */
  readonly request: (userId: string, email: string) => Effect.Effect<Option.Option<{ readonly confirm: string; readonly unsubscribe: string }>>
  /** The sign-up a confirmation link belongs to, without confirming it (mail scanners open links). */
  readonly findByConfirm: (token: string) => Effect.Effect<Option.Option<Subscription>>
  /** Safe to repeat. None when the link expired, was replaced, or the address unsubscribed since. */
  readonly confirm: (token: string) => Effect.Effect<Option.Option<Subscription>>
  readonly findByUnsubscribe: (token: string) => Effect.Effect<Option.Option<Subscription>>
  /** Safe to repeat. An address that never confirmed is deleted; a confirmed one is kept, marked unsubscribed. */
  readonly unsubscribe: (token: string) => Effect.Effect<Option.Option<Subscription>>
  /** The reader wants no trace of the address on this list. */
  readonly erase: (token: string) => Effect.Effect<void>
  /** A writer's list: those who confirmed, and how many haven't yet. */
  readonly list: (userId: string) => Effect.Effect<{ readonly subscribers: ReadonlyArray<Subscriber>; readonly pending: number }>
  /** The lists this address is confirmed on, or was. */
  readonly ofEmail: (email: string) => Effect.Effect<ReadonlyArray<{ readonly userId: string; readonly subscriber: Subscriber }>>
  /** The writer's account is going, and their list with it. */
  readonly purge: (userId: string) => Effect.Effect<void>
  /** The address's account is going: take it off everyone's list. */
  readonly forgetEmail: (email: string) => Effect.Effect<void>
}

export const newToken = () => randomBytes(32).toString("base64url")
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex")

interface Row {
  userId: string
  email: string
  status: SubscriptionStatus
  confirmedAt?: string
  unsubscribedAt?: string
  confirmHash?: string
  expiresAt?: number
  /** Kept as it is, not hashed: every email sent later has to carry it, and all it can do is take the address off. */
  unsubscribeToken: string
}

const subscriberOf = (r: Row): Subscriber => ({
  email: r.email, status: r.status === "confirmed" ? "confirmed" : "unsubscribed", confirmedAt: r.confirmedAt!,
  ...(r.unsubscribedAt ? { unsubscribedAt: r.unsubscribedAt } : {})
})
const newest = (a: { confirmedAt: string; email: string }, b: { confirmedAt: string; email: string }) =>
  b.confirmedAt.localeCompare(a.confirmedAt) || a.email.localeCompare(b.email)

/** Unconfirmed and confirmation links that lapse after this long. */
export const CONFIRM_MS = 7 * 24 * 60 * 60_000

/** Readers' email addresses, by writer. */
export class Subscribers extends Context.Service<Subscribers, SubscribersShape>()("pocketpress/Subscribers") {
  static readonly layerMemory = Layer.sync(Subscribers, () => {
    const lists = new Map<string, Map<string, Row>>() // userId -> email ->
    const byUnsubscribe = new Map<string, Row>()
    const byConfirm = new Map<string, Row>() // hash ->
    const all = () => [...lists.values()].flatMap((l) => [...l.values()])
    const dropConfirm = (r: Row) => {
      if (r.confirmHash) byConfirm.delete(r.confirmHash)
      delete r.confirmHash
      delete r.expiresAt
    }
    const drop = (r: Row) => {
      dropConfirm(r)
      byUnsubscribe.delete(r.unsubscribeToken)
      lists.get(r.userId)?.delete(r.email)
    }
    let sweptAt = 0
    /** Forget sign-ups nobody confirmed in time. */
    const sweep = (now: number) => {
      if (now - sweptAt < 60_000) return
      sweptAt = now
      for (const r of all()) if (r.status === "pending" && r.expiresAt! < now) drop(r)
    }
    const view = (r: Row | undefined) => r ? Option.some<Subscription>({ userId: r.userId, email: r.email, status: r.status }) : Option.none()
    /** The row a confirmation link still works for. */
    const confirmable = (token: string) => {
      const r = byConfirm.get(hashToken(token))
      return r && (r.status === "confirmed" || r.expiresAt! >= Date.now()) ? r : undefined
    }
    return Subscribers.of({
      request: (userId, email) =>
        Effect.sync(() => {
          const now = Date.now()
          sweep(now)
          let list = lists.get(userId)
          if (!list) lists.set(userId, (list = new Map()))
          let r = list.get(email)
          if (r?.status === "confirmed" || (!r && list.size >= MAX_SUBSCRIBERS_PER_BLOG)) return Option.none()
          if (!r) {
            r = { userId, email, status: "pending", unsubscribeToken: newToken() }
            list.set(email, r)
            byUnsubscribe.set(r.unsubscribeToken, r)
          }
          dropConfirm(r)
          const confirm = newToken()
          r.confirmHash = hashToken(confirm)
          r.expiresAt = now + CONFIRM_MS
          byConfirm.set(r.confirmHash, r)
          return Option.some({ confirm, unsubscribe: r.unsubscribeToken })
        }),
      findByConfirm: (token) => Effect.sync(() => view(confirmable(token))),
      confirm: (token) =>
        Effect.sync(() => {
          const r = confirmable(token)
          if (r && r.status !== "confirmed") {
            r.status = "confirmed"
            r.confirmedAt = new Date().toISOString()
            delete r.unsubscribedAt
          }
          return view(r)
        }),
      findByUnsubscribe: (token) => Effect.sync(() => view(byUnsubscribe.get(token))),
      unsubscribe: (token) =>
        Effect.sync(() => {
          const r = byUnsubscribe.get(token)
          if (!r) return Option.none()
          if (r.status === "pending") drop(r)
          else {
            if (r.status === "confirmed") {
              r.status = "unsubscribed"
              r.unsubscribedAt = new Date().toISOString()
            }
            dropConfirm(r)
          }
          return view(r)
        }),
      erase: (token) => Effect.sync(() => { const r = byUnsubscribe.get(token); if (r) drop(r) }),
      list: (userId) =>
        Effect.sync(() => {
          const rows = [...(lists.get(userId)?.values() ?? [])]
          const now = Date.now()
          return {
            subscribers: rows.filter((r) => r.status !== "pending").map(subscriberOf).sort(newest),
            pending: rows.filter((r) => r.status === "pending" && r.expiresAt! >= now).length
          }
        }),
      ofEmail: (email) =>
        Effect.sync(() => all().filter((r) => r.email === email && r.status !== "pending").map((r) => ({ userId: r.userId, subscriber: subscriberOf(r) }))),
      purge: (userId) => Effect.sync(() => { for (const r of [...(lists.get(userId)?.values() ?? [])]) drop(r); lists.delete(userId) }),
      forgetEmail: (email) => Effect.sync(() => { for (const r of all()) if (r.email === email) drop(r) })
    })
  })
}
