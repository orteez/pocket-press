import { ImageNotFound } from "@pocketpress/schema"
import { Effect, Layer, Option } from "effect"
import { Db } from "./Db.ts"
import { imageRoomProblem, ImageStore, type ImageRecord } from "./ImageStore.ts"

const toRecord = (r: Record<string, any>): ImageRecord => ({
  imageId: r.image_id, ownerId: r.owner_id, type: r.type, bytes: r.bytes, smallBytes: r.small_bytes,
  width: r.width, height: r.height, ready: r.ready, createdAt: r.created_at
})

/** Picture records in Postgres. Same rules as in memory; one reservation per owner at a time. */
export const imageStorePg = Layer.effect(
  ImageStore,
  Effect.gen(function* () {
    const db = yield* Db
    return ImageStore.of({
      reserve: (ownerId, imageId, meta, maxBytes) =>
        db.tx((q) =>
          Effect.gen(function* () {
            yield* q("select pg_advisory_xact_lock(hashtext($1))", [`images:${ownerId}`])
            const rows = yield* q("select * from images where image_id = $1 for update", [imageId])
            const found = rows[0] ? toRecord(rows[0]) : undefined
            if (found && found.ownerId !== ownerId) return yield* new ImageNotFound({ imageId })
            if (found?.ready) return found
            const held = (yield* q(
              "select count(*)::int as count, coalesce(sum(bytes + small_bytes), 0)::float8 as bytes from images where owner_id = $1 and image_id <> $2",
              [ownerId, imageId]
            ))[0]!
            const problem = imageRoomProblem({ count: held.count, bytes: held.bytes }, meta, maxBytes)
            if (problem) return yield* problem
            // Another owner could take this id between the select and here: the insert then updates nothing.
            const saved = yield* q(
              `insert into images (image_id, owner_id, type, bytes, small_bytes, width, height, ready, created_at)
               values ($1,$2,$3,$4,$5,$6,$7,false,$8)
               on conflict (image_id) do update set type=$3, bytes=$4, small_bytes=$5, width=$6, height=$7 where images.owner_id = $2
               returning *`,
              [imageId, ownerId, meta.type, meta.bytes, meta.smallBytes, meta.width, meta.height, found?.createdAt ?? new Date().toISOString()]
            )
            return saved[0] ? toRecord(saved[0]) : yield* new ImageNotFound({ imageId })
          })
        ),
      get: (ownerId, imageId) =>
        Effect.map(db.query("select * from images where image_id = $1 and owner_id = $2", [imageId, ownerId]), (rows) =>
          rows[0] ? Option.some(toRecord(rows[0])) : Option.none()),
      markReady: (ownerId, imageId) => Effect.asVoid(db.query("update images set ready = true where image_id = $1 and owner_id = $2", [imageId, ownerId])),
      readyAmong: (ownerId, imageIds) =>
        Effect.map(db.query("select image_id from images where owner_id = $1 and image_id = any($2) and ready", [ownerId, imageIds]), (rows) =>
          new Set(rows.map((r) => r.image_id as string))),
      list: (ownerId) =>
        Effect.map(db.query("select image_id from images where owner_id = $1", [ownerId]), (rows) => rows.map((r) => r.image_id as string)),
      remove: (ownerId, imageId) => Effect.asVoid(db.query("delete from images where image_id = $1 and owner_id = $2", [imageId, ownerId]))
    })
  })
)
