import { MAX_SUBSCRIBERS_PER_BLOG, type Subscriber } from "@pocketpress/schema"
import { Effect, Layer, Option } from "effect"
import { Db } from "./Db.ts"
import { CONFIRM_MS, hashToken, newToken, Subscribers, type Subscription } from "./Subscribers.ts"

const subscriptionOf = ([r]: Array<Record<string, any>>) =>
  r ? Option.some<Subscription>({ userId: r.user_id, email: r.email, status: r.status }) : Option.none()
const subscriberOf = (r: Record<string, any>): Subscriber => ({
  email: r.email, status: r.status, confirmedAt: r.confirmed_at, ...(r.unsubscribed_at ? { unsubscribedAt: r.unsubscribed_at } : {})
})

export const subscribersPg = Layer.effect(
  Subscribers,
  Effect.gen(function* () {
    const db = yield* Db
    let sweptAt = 0
    const byConfirm = (token: string) =>
      Effect.map(
        db.query("select user_id, email, status from subscribers where confirm_hash = $1 and (status = 'confirmed' or expires_at >= $2)", [hashToken(token), Date.now()]),
        subscriptionOf
      )
    const byUnsubscribe = (token: string) =>
      Effect.map(db.query("select user_id, email, status from subscribers where unsubscribe_token = $1", [token]), subscriptionOf)
    return Subscribers.of({
      request: (userId, email) =>
        Effect.gen(function* () {
          const now = Date.now()
          if (now - sweptAt >= 60_000) {
            sweptAt = now
            yield* db.query("delete from subscribers where status = 'pending' and expires_at < $1", [now])
          }
          const [count] = yield* db.query(
            "select count(*) as n, bool_or(email = $2) as known from subscribers where user_id = $1", [userId, email])
          if (!count!.known && Number(count!.n) >= MAX_SUBSCRIBERS_PER_BLOG) return Option.none()
          const confirm = newToken()
          const [row] = yield* db.query(
            `insert into subscribers (user_id, email, status, created_at, confirm_hash, expires_at, unsubscribe_token)
             values ($1, $2, 'pending', $3, $4, $5, $6)
             on conflict (user_id, email) do update set confirm_hash = excluded.confirm_hash, expires_at = excluded.expires_at
             where subscribers.status <> 'confirmed'
             returning unsubscribe_token`,
            [userId, email, new Date(now).toISOString(), hashToken(confirm), now + CONFIRM_MS, newToken()]
          )
          return row ? Option.some({ confirm, unsubscribe: row.unsubscribe_token as string }) : Option.none()
        }),
      findByConfirm: byConfirm,
      confirm: (token) =>
        Effect.andThen(
          db.query(
            `update subscribers set status = 'confirmed', confirmed_at = $2, unsubscribed_at = null
             where confirm_hash = $1 and status <> 'confirmed' and expires_at >= $3`,
            [hashToken(token), new Date().toISOString(), Date.now()]
          ),
          byConfirm(token)
        ),
      findByUnsubscribe: byUnsubscribe,
      unsubscribe: (token) =>
        Effect.gen(function* () {
          const [gone] = yield* db.query("delete from subscribers where unsubscribe_token = $1 and status = 'pending' returning user_id, email, status", [token])
          if (gone) return subscriptionOf([gone])
          yield* db.query(
            `update subscribers set status = 'unsubscribed', confirm_hash = null, expires_at = null,
             unsubscribed_at = coalesce(case when status = 'unsubscribed' then unsubscribed_at end, $2)
             where unsubscribe_token = $1`,
            [token, new Date().toISOString()]
          )
          return yield* byUnsubscribe(token)
        }),
      erase: (token) => Effect.asVoid(db.query("delete from subscribers where unsubscribe_token = $1", [token])),
      list: (userId) =>
        Effect.gen(function* () {
          const rows = yield* db.query(
            "select email, status, confirmed_at, unsubscribed_at from subscribers where user_id = $1 and status <> 'pending' order by confirmed_at desc, email", [userId])
          const [pending] = yield* db.query("select count(*) as n from subscribers where user_id = $1 and status = 'pending' and expires_at >= $2", [userId, Date.now()])
          return { subscribers: rows.map(subscriberOf), pending: Number(pending!.n) }
        }),
      ofEmail: (email) =>
        Effect.map(
          db.query("select user_id, email, status, confirmed_at, unsubscribed_at from subscribers where email = $1 and status <> 'pending'", [email]),
          (rows) => rows.map((r) => ({ userId: r.user_id as string, subscriber: subscriberOf(r) }))
        ),
      purge: (userId) => Effect.asVoid(db.query("delete from subscribers where user_id = $1", [userId])),
      forgetEmail: (email) => Effect.asVoid(db.query("delete from subscribers where email = $1", [email]))
    })
  })
)
