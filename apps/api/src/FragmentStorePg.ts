import { MAX_FRAGMENTS_PER_ACCOUNT, quotaExceeded, type Fragment } from "@pocketpress/schema"
import { Effect, Layer } from "effect"
import { Db } from "./Db.ts"
import { FragmentStore } from "./FragmentStore.ts"

/** The inbox in Postgres. Same rules as in memory: the later `updatedAt` wins, and the creation time never changes. */
export const fragmentStorePg = Layer.effect(
  FragmentStore,
  Effect.gen(function* () {
    const db = yield* Db
    return FragmentStore.of({
      list: (ownerId) =>
        Effect.map(db.query("select data from fragments where owner_id = $1 order by created_at desc", [ownerId]), (rows) => rows.map((r) => r.data as Fragment)),
      save: (ownerId, fragmentId, payload) =>
        db.tx((q) =>
          Effect.gen(function* () {
            const incoming: Fragment = { fragmentId, ...payload }
            yield* q("select pg_advisory_xact_lock(hashtext($1))", [`fragments:${ownerId}`])
            const rows = yield* q("select owner_id, data from fragments where fragment_id = $1 for update", [fragmentId])
            const existing = rows[0]
            if (existing && existing.owner_id !== ownerId) return incoming
            if (!existing && ((yield* q("select count(*)::int as n from fragments where owner_id = $1", [ownerId]))[0]!.n as number) >= MAX_FRAGMENTS_PER_ACCOUNT) {
              return yield* quotaExceeded("fragments")
            }
            const before = existing?.data as Fragment | undefined
            if (before && before.updatedAt > payload.updatedAt) return before
            const stored = before ? { ...incoming, createdAt: before.createdAt } : incoming
            yield* q(
              `insert into fragments (fragment_id, owner_id, created_at, updated_at, data) values ($1,$2,$3,$4,$5)
               on conflict (fragment_id) do update set updated_at = $4, data = $5`,
              [fragmentId, ownerId, stored.createdAt, stored.updatedAt, JSON.stringify(stored)]
            )
            return stored
          })
        ),
      purge: (ownerId) => Effect.asVoid(db.query("delete from fragments where owner_id = $1", [ownerId])),
      remove: (ownerId, fragmentId) => Effect.asVoid(db.query("delete from fragments where fragment_id = $1 and owner_id = $2", [fragmentId, ownerId]))
    })
  })
)
