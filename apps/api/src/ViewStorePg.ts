import { Effect, Layer } from "effect"
import { Db } from "./Db.ts"
import { addView, rowsOf, ViewStore, type ViewRow, type ViewTable } from "./Views.ts"

const rowOf = (r: Record<string, any>): ViewRow => ({ userId: r.owner_id, postId: r.post_id, day: r.day, source: r.source, views: Number(r.views) })

/** Reader counts in Postgres. One statement writes a whole minute of views. */
export const viewStorePg = Layer.effect(
  ViewStore,
  Effect.gen(function* () {
    const db = yield* Db
    return ViewStore.of({
      add: (rows) =>
        db.tx((q) =>
          Effect.gen(function* () {
            // Two servers during a deploy mustn't both fill a post's last source slot.
            yield* q("select pg_advisory_xact_lock(hashtext($1))", ["post_views"])
            const stored = yield* q(
              `select v.owner_id, v.post_id, v.day, v.source, 0 as views from post_views v
               join (select distinct * from unnest($1::text[], $2::text[], $3::text[]) as t(owner_id, post_id, day)) t using (owner_id, post_id, day)`,
              [rows.map((r) => r.userId), rows.map((r) => r.postId), rows.map((r) => r.day)]
            )
            // Seeded with the names already there (at zero), so the same rule decides who gets a slot as in memory.
            const table: ViewTable = new Map()
            for (const r of stored) addView(table, rowOf(r))
            for (const r of rows) addView(table, r)
            const add = rowsOf(table).filter((r) => r.views > 0)
            yield* q(
              `insert into post_views (owner_id, post_id, day, source, views)
               select * from unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::bigint[])
               on conflict (owner_id, post_id, day, source) do update set views = post_views.views + excluded.views`,
              [add.map((r) => r.userId), add.map((r) => r.postId), add.map((r) => r.day), add.map((r) => r.source), add.map((r) => r.views)]
            )
          })
        ),
      list: (userId, since) =>
        Effect.map(db.query("select * from post_views where owner_id = $1 and day >= $2", [userId, since]), (rows) => rows.map(rowOf)),
      forgetPost: (userId, postId) => Effect.asVoid(db.query("delete from post_views where owner_id = $1 and post_id = $2", [userId, postId])),
      purge: (userId) => Effect.asVoid(db.query("delete from post_views where owner_id = $1", [userId])),
      prune: (before) => Effect.asVoid(db.query("delete from post_views where day < $1", [before]))
    })
  })
)
