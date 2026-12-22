import { Effect, Layer, Option } from "effect"
import { randomBytes } from "node:crypto"
import { AiStore, type Reserved } from "./AiStore.ts"
import { Db, type Query } from "./Db.ts"

const usedBy = (q: Query, userId: string, month: string) =>
  Effect.map(q("select count(*) as n from ai_calls where user_id = $1 and month = $2 and counted", [userId, month]), (rows) => Number(rows[0]!.n))
const spentIn = (q: Query, month: string) =>
  Effect.map(q("select coalesce(sum(micro_usd), 0) as n from ai_calls where month = $1", [month]), (rows) => Number(rows[0]!.n))

export const aiStorePg = Layer.effect(
  AiStore,
  Effect.gen(function* () {
    const db = yield* Db
    return AiStore.of({
      allowedAt: (userId) =>
        Effect.map(db.query("select allowed_at from ai_consents where user_id = $1", [userId]), (rows) => Option.fromUndefinedOr(rows[0]?.allowed_at as string | undefined)),
      allow: (userId, at) =>
        Effect.asVoid(db.query("insert into ai_consents (user_id, allowed_at) values ($1, $2) on conflict (user_id) do nothing", [userId, at])),
      revoke: (userId) => Effect.asVoid(db.query("delete from ai_consents where user_id = $1", [userId])),
      used: (userId, month) => usedBy(db.query, userId, month),
      spent: (month) => spentIn(db.query, month),
      reserve: (r) =>
        db.tx((q) => Effect.gen(function* () {
          // One reservation at a time, for the whole server: the budget is a sum over everyone.
          yield* q("select pg_advisory_xact_lock(727275)")
          const used = yield* usedBy(q, r.userId, r.month)
          if (used >= r.limit) return { ok: false, reason: "quota" } as Reserved
          if ((yield* spentIn(q, r.month)) + r.worstMicroUsd > r.budgetMicroUsd) return { ok: false, reason: "budget" } as Reserved
          const id = `ai_${randomBytes(12).toString("base64url")}`
          yield* q("insert into ai_calls (call_id, user_id, month, micro_usd, counted) values ($1, $2, $3, $4, true)", [id, r.userId, r.month, r.worstMicroUsd])
          return { ok: true, id, used: used + 1 } as Reserved
        })),
      settle: (id, result) =>
        Effect.asVoid(db.query("update ai_calls set micro_usd = $2, counted = $3 where call_id = $1", [id, result.microUsd, result.counted])),
      forget: (userId) =>
        db.tx((q) => Effect.gen(function* () {
          yield* q("delete from ai_consents where user_id = $1", [userId])
          yield* q("update ai_calls set user_id = null where user_id = $1", [userId])
        }))
    })
  })
)
