import {
  BlogNotSetUp, DraftChanged, HandleTaken, MAX_REVISIONS_PER_POST, MAX_SERIES, NothingToPublish, normalizeTags, plainText, resolveBlock, SeriesNotFound,
  slugify, TooManySeries, uniqueSlug,
  type BlogSettings, type Publication, type Revision
} from "@pocketpress/schema"
import { Effect, Layer, Option } from "effect"
import { randomBytes } from "node:crypto"
import { Db } from "./Db.ts"
import { dayAgo, makeStamps, Publishing, tooManyPosts, type Published, type PublicationRecord, type SeriesRecord } from "./Publishing.ts"

const newId = (prefix: string) => `${prefix}${randomBytes(9).toString("base64url")}`

const seriesOf = (r: Record<string, any>): SeriesRecord => ({ seriesId: r.series_id, slug: r.slug, title: r.title, description: r.description })

/** What a public page needs of a publication: its row without the revision history, carrying only the newest revision as `last`. */
const LIVE_COLUMNS = "post_id, slug, published_at, series_id, revisions->-1 as last"

const publishedOf = (r: Record<string, any>): Published => {
  const revisions = r.revisions as Array<Revision> | undefined
  const last = (r.last ?? revisions![revisions!.length - 1]) as Revision
  const publication: PublicationRecord = {
    postId: r.post_id, revisionId: last.revisionId, slug: r.slug, title: last.title, tags: last.tags, themeId: last.themeId,
    seriesId: r.series_id ?? null, publishedAt: r.published_at, updatedAt: last.createdAt, draftVersion: last.draftVersion
  }
  return { publication, revision: last }
}

/** Blogs, revisions and what's live, in Postgres. Same rules as in memory; one writer per user at a time. */
export const publishingPg = Layer.effect(
  Publishing,
  Effect.gen(function* () {
    const db = yield* Db
    const stamps = makeStamps()
    const lock = (q: typeof db.query, userId: string) => q("select pg_advisory_xact_lock(hashtext($1))", [`publishing:${userId}`])

    return Publishing.of({
      getBlog: (userId) =>
        Effect.map(db.query("select settings from blogs where user_id = $1", [userId]), (rows) => rows[0] ? Option.some(rows[0].settings as BlogSettings) : Option.none()),
      blogByHandle: (handle) =>
        Effect.map(db.query("select user_id, settings from blogs where handle = $1", [handle]), (rows) =>
          rows[0] ? Option.some({ userId: rows[0].user_id as string, blog: rows[0].settings as BlogSettings }) : Option.none()),
      saveBlog: (userId, settings) =>
        db.tx((q) =>
          Effect.gen(function* () {
            yield* lock(q, userId)
            // Two writers claiming the same new handle at once: the second waits, then sees it taken.
            yield* q("select pg_advisory_xact_lock(hashtext($1))", [`handle:${settings.handle}`])
            const owner = (yield* q("select user_id from blogs where handle = $1", [settings.handle]))[0]?.user_id
            if (owner !== undefined && owner !== userId) return yield* new HandleTaken({ handle: settings.handle })
            // One row per writer: a new handle frees the old one, and the old address stops working.
            const old = (yield* q("select settings from blogs where user_id = $1", [userId]))[0]?.settings as BlogSettings | undefined
            const before = old?.handle
            const tweaks = settings.tweaks ?? old?.tweaks
            const saved = { ...settings, title: settings.title.trim(), description: settings.description.trim(), ...(tweaks ? { tweaks } : {}) }
            yield* q(
              `insert into blogs (user_id, handle, settings) values ($1,$2,$3) on conflict (user_id) do update set handle = $2, settings = $3`,
              [userId, saved.handle, JSON.stringify(saved)]
            )
            stamps.bump(`u:${userId}`, `h:${saved.handle}`, ...(before ? [`h:${before}`] : []))
            return saved
          })
        ),
      publish: (userId, draft, request, maxNewPerDay) =>
        db.tx((q) =>
          Effect.gen(function* () {
            yield* lock(q, userId)
            if (!(yield* q("select 1 from blogs where user_id = $1", [userId]))[0]) {
              return yield* new BlogNotSetUp({ message: "Set up your blog before publishing." })
            }
            if (typeof request.seriesId === "string" && !(yield* q("select 1 from series where user_id = $1 and series_id = $2", [userId, request.seriesId]))[0]) {
              return yield* new SeriesNotFound({ seriesId: request.seriesId })
            }
            if (draft.version !== request.expectedVersion) return yield* new DraftChanged({ currentVersion: draft.version })
            const title = draft.title.trim()
            if (!title) return yield* new NothingToPublish({ message: "Give the post a title before publishing." })
            const blocks = draft.blocks.map(resolveBlock)
            if (!blocks.some((b) => b.type !== "divider" && plainText(b.content).trim())) {
              return yield* new NothingToPublish({ message: "Write something before publishing." })
            }
            const now = new Date().toISOString()
            const revision: Revision = {
              revisionId: newId("rev_"), postId: draft.postId, title, tags: normalizeTags(draft.tags), blocks,
              themeId: request.themeId, createdAt: now, draftVersion: draft.version
            }
            const found = (yield* q("select * from publications where post_id = $1", [draft.postId]))[0]
            if (found && found.user_id !== userId) return yield* new NothingToPublish({ message: "This post can't be published." })
            if (!found) {
              if (maxNewPerDay !== undefined) {
                yield* q("delete from first_publishes where user_id = $1 and at <= $2", [userId, dayAgo(now)])
                const recent = (yield* q("select count(*) as n from first_publishes where user_id = $1", [userId]))[0]!
                if (Number(recent.n) >= maxNewPerDay) return yield* tooManyPosts(maxNewPerDay)
                yield* q("insert into first_publishes (user_id, at) values ($1, $2)", [userId, now])
              }
              const taken = new Set((yield* q("select slug from publications where user_id = $1", [userId])).map((r) => r.slug as string))
              yield* q(
                `insert into publications (post_id, user_id, slug, published_at, live, theme_id, series_id, revisions) values ($1,$2,$3,$4,true,$5,$6,$7)`,
                [draft.postId, userId, uniqueSlug(slugify(title), taken), now, request.themeId, typeof request.seriesId === "string" ? request.seriesId : null, JSON.stringify([revision])]
              )
            } else {
              // Back after being taken down: it keeps its address, and readers see the first publish date.
              // Publishing again without editing replaces the last revision; only the latest few are kept.
              const earlier = found.revisions as Array<Revision>
              const kept = earlier[earlier.length - 1]?.draftVersion === draft.version ? earlier.slice(0, -1) : earlier
              const revisions = [...kept, revision].slice(-MAX_REVISIONS_PER_POST)
              const seriesId = request.seriesId === undefined ? found.series_id : request.seriesId
              yield* q(
                "update publications set live = true, theme_id = $2, series_id = $3, revisions = $4 where post_id = $1",
                [draft.postId, request.themeId, seriesId, JSON.stringify(revisions)]
              )
            }
            stamps.bump(`u:${userId}`)
            return publishedOf((yield* q("select * from publications where post_id = $1", [draft.postId]))[0]!).publication
          })
        ),
      listSeries: (userId) =>
        Effect.map(db.query("select * from series where user_id = $1 order by position", [userId]), (rows) => rows.map(seriesOf)),
      seriesBySlug: (userId, slug) =>
        Effect.map(db.query("select * from series where user_id = $1 and slug = $2", [userId, slug]), (rows) => rows[0] ? Option.some(seriesOf(rows[0])) : Option.none()),
      createSeries: (userId, settings) =>
        db.tx((q) =>
          Effect.gen(function* () {
            yield* lock(q, userId)
            if (!(yield* q("select 1 from blogs where user_id = $1", [userId]))[0]) {
              return yield* new BlogNotSetUp({ message: "Set up your blog before adding a series." })
            }
            const mine = yield* q("select slug from series where user_id = $1", [userId])
            if (mine.length >= MAX_SERIES) return yield* new TooManySeries({ message: `A blog can have up to ${MAX_SERIES} series.` })
            const title = settings.title.trim()
            const created: SeriesRecord = {
              seriesId: newId("ser_"), title, description: settings.description.trim(), slug: uniqueSlug(slugify(title), new Set(mine.map((s) => s.slug as string)))
            }
            yield* q("insert into series (series_id, user_id, slug, title, description) values ($1,$2,$3,$4,$5)", [created.seriesId, userId, created.slug, created.title, created.description])
            stamps.bump(`u:${userId}`)
            return created
          })
        ),
      saveSeries: (userId, seriesId, settings) =>
        Effect.gen(function* () {
          const rows = yield* db.query(
            "update series set title = $3, description = $4 where user_id = $1 and series_id = $2 returning *",
            [userId, seriesId, settings.title.trim(), settings.description.trim()]
          )
          if (!rows[0]) return yield* new SeriesNotFound({ seriesId })
          stamps.bump(`u:${userId}`)
          return seriesOf(rows[0])
        }),
      deleteSeries: (userId, seriesId) =>
        db.tx((q) =>
          Effect.gen(function* () {
            yield* q("delete from series where user_id = $1 and series_id = $2", [userId, seriesId])
            yield* q("update publications set series_id = null where user_id = $1 and series_id = $2", [userId, seriesId])
            stamps.bump(`u:${userId}`)
          })
        ),
      unpublish: (userId, postId) =>
        Effect.andThen(db.query("update publications set live = false where post_id = $1 and user_id = $2", [postId, userId]), Effect.sync(() => stamps.bump(`u:${userId}`))),
      forget: (userId, postId) =>
        Effect.andThen(db.query("delete from publications where post_id = $1 and user_id = $2", [postId, userId]), Effect.sync(() => stamps.bump(`u:${userId}`))),
      purge: (userId) =>
        db.tx((q) =>
          Effect.gen(function* () {
            yield* lock(q, userId)
            const handle = (yield* q("select handle from blogs where user_id = $1", [userId]))[0]?.handle as string | undefined
            yield* q("delete from publications where user_id = $1", [userId])
            yield* q("delete from first_publishes where user_id = $1", [userId])
            yield* q("delete from series where user_id = $1", [userId])
            yield* q("delete from blogs where user_id = $1", [userId])
            stamps.bump(`u:${userId}`, ...(handle ? [`h:${handle}`] : []))
          })
        ),
      listLive: (userId, limit) =>
        Effect.map(
          db.query(`select ${LIVE_COLUMNS} from publications where user_id = $1 and live order by published_at desc${limit === undefined ? "" : " limit $2"}`, limit === undefined ? [userId] : [userId, limit]),
          (rows) => rows.map(publishedOf)
        ),
      liveBySlug: (userId, slug) =>
        Effect.map(db.query(`select ${LIVE_COLUMNS} from publications where user_id = $1 and live and slug = $2`, [userId, slug]), (rows) => rows[0] ? Option.some(publishedOf(rows[0])) : Option.none()),
      stamp: stamps.get,
      touch: (userId, handle) => Effect.sync(() => stamps.bump(`u:${userId}`, `h:${handle}`))
    })
  })
)
