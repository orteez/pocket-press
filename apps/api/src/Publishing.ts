import {
  BlogNotSetUp, DraftChanged, HandleTaken, MAX_REVISIONS_PER_POST, MAX_SERIES, NothingToPublish, normalizeTags, plainText, PublishRefused, resolveBlock, SeriesNotFound,
  slugify, TooManySeries, uniqueSlug, imageIdOf, type ResolvedBlock,
  type BlogSettings, type PostDraft, type Publication, type PublishRequest, type Revision, type SeriesSettings
} from "@pocketpress/schema"
import { Context, Effect, Layer, Option } from "effect"
import { randomBytes } from "node:crypto"

/** A publication as stored; the handler adds its public URL. */
export type PublicationRecord = Omit<Publication, "url">

/** A series as stored; the handler adds its URL and live post count. */
export interface SeriesRecord extends SeriesSettings {
  readonly seriesId: string
  readonly slug: string
}

export interface Published {
  readonly publication: PublicationRecord
  readonly revision: Revision
}

export interface PublishingShape {
  readonly getBlog: (userId: string) => Effect.Effect<Option.Option<BlogSettings>>
  /** The owner and settings of the blog at this handle. */
  readonly blogByHandle: (handle: string) => Effect.Effect<Option.Option<{ readonly userId: string; readonly blog: BlogSettings }>>
  /** Create or update the writer's blog. A handle someone else has fails with HandleTaken. */
  readonly saveBlog: (userId: string, settings: BlogSettings) => Effect.Effect<BlogSettings, HandleTaken>
  /**
   * Snapshot the draft's chosen versions into a new immutable revision and make it the live
   * one. The draft must still be at `request.expectedVersion`.
   */
  readonly publish: (
    userId: string,
    draft: PostDraft,
    request: PublishRequest,
    /** Refuse a first-time publish when this many posts already went out for the first time in the last 24 hours. */
    maxNewPerDay?: number
  ) => Effect.Effect<PublicationRecord, BlogNotSetUp | DraftChanged | NothingToPublish | SeriesNotFound | PublishRefused>
  readonly listSeries: (userId: string) => Effect.Effect<ReadonlyArray<SeriesRecord>>
  readonly seriesBySlug: (userId: string, slug: string) => Effect.Effect<Option.Option<SeriesRecord>>
  readonly createSeries: (userId: string, settings: SeriesSettings) => Effect.Effect<SeriesRecord, BlogNotSetUp | TooManySeries>
  /** Rename or re-describe a series; its address stays. */
  readonly saveSeries: (userId: string, seriesId: string, settings: SeriesSettings) => Effect.Effect<SeriesRecord, SeriesNotFound>
  /** Delete a series; its posts stay live, outside any series. */
  readonly deleteSeries: (userId: string, seriesId: string) => Effect.Effect<void>
  /** Take a post off the blog. It keeps its slug for when it's published again. */
  readonly unpublish: (userId: string, postId: string) => Effect.Effect<void>
  /** The post was deleted: forget it and its revisions. */
  readonly forget: (userId: string, postId: string) => Effect.Effect<void>
  /** The account is being deleted: the blog, its address, series and every publication go, and the address is free again. */
  readonly purge: (userId: string) => Effect.Effect<void>
  /** The writer's live posts, newest first (by first publish); at most `limit` of them when given. */
  readonly listLive: (userId: string, limit?: number) => Effect.Effect<ReadonlyArray<Published>>
  readonly liveBySlug: (userId: string, slug: string) => Effect.Effect<Option.Option<Published>>
  /**
   * A counter that goes up whenever something a public page shows changes in this process, so a
   * render cache can tell its entry is out of date. Keys: `u:<userId>` (posts, series, the blog)
   * and `h:<handle>` (the address: it moved, was freed, or the blog was taken down or put back).
   */
  readonly stamp: (key: string) => number
  /** The blog's public pages changed for a reason the store can't see (an admin took it down, or put it back). */
  readonly touch: (userId: string, handle: string) => Effect.Effect<void>
}

/** In-process change counters for `PublishingShape.stamp`. */
export const makeStamps = () => {
  const counts = new Map<string, number>()
  return {
    get: (key: string) => counts.get(key) ?? 0,
    bump: (...keys: Array<string>) => { for (const k of keys) counts.set(k, (counts.get(k) ?? 0) + 1) }
  }
}

/** Words, or a picture: otherwise there's nothing to publish. */
export const hasSomethingToRead = (blocks: ReadonlyArray<ResolvedBlock>): boolean =>
  blocks.some((b) => (b.type === "image" ? imageIdOf(b.attrs) !== undefined || typeof b.attrs?.["src"] === "string" : false) ||
    (b.type !== "divider" && plainText(b.content).trim() !== ""))

export const dayAgo = (now: string): string => new Date(Date.parse(now) - 24 * 60 * 60_000).toISOString()

export const tooManyPosts = (max: number) =>
  new PublishRefused({ reason: "too-many-posts", message: `New accounts can publish ${max} new posts a day. This one is saved, so publish it tomorrow.` })

const newId = (prefix: string) => `${prefix}${randomBytes(9).toString("base64url")}`

/**
 * Blogs, revisions and what's live. In memory like everything else until Postgres: a restart
 * takes every blog offline (devices keep the drafts, so writers can publish again).
 */
export class Publishing extends Context.Service<Publishing, PublishingShape>()("pocketpress/Publishing") {
  static readonly layerMemory = Layer.sync(Publishing, () => {
    const blogs = new Map<string, BlogSettings>() // userId ->
    const handles = new Map<string, string>() // handle -> userId
    interface Entry {
      userId: string
      slug: string
      publishedAt: string
      live: boolean
      themeId: Publication["themeId"]
      seriesId: string | null
      revisions: Array<Revision>
    }
    const posts = new Map<string, Entry>() // postId ->
    const seriesByUser = new Map<string, Array<SeriesRecord>>() // userId ->
    const postsOf = new Map<string, Set<string>>() // userId -> postIds, so one blog's pages never scan everyone's posts
    /** When each writer's recent first-time publishes happened. Outlives the post, so deleting one frees no slot. */
    const firstPublishes = new Map<string, Array<string>>()
    const stamps = makeStamps()
    const own = (userId: string) => [...(postsOf.get(userId) ?? [])].flatMap((id) => { const e = posts.get(id); return e ? [[id, e] as const] : [] })
    const seriesOf = (userId: string) => seriesByUser.get(userId) ?? []

    const record = (postId: string, e: Entry): PublicationRecord => {
      const r = e.revisions[e.revisions.length - 1]!
      return {
        postId, revisionId: r.revisionId, slug: e.slug, title: r.title, tags: r.tags, themeId: r.themeId, seriesId: e.seriesId,
        publishedAt: e.publishedAt, updatedAt: r.createdAt, draftVersion: r.draftVersion
      }
    }
    const live = (userId: string, limit?: number): Array<Published> => {
      const all = own(userId).filter(([, e]) => e.live)
        .map(([id, e]) => ({ publication: record(id, e), revision: e.revisions[e.revisions.length - 1]! }))
        .sort((a, b) => b.publication.publishedAt.localeCompare(a.publication.publishedAt))
      return limit === undefined ? all : all.slice(0, limit)
    }

    return Publishing.of({
      getBlog: (userId) => Effect.sync(() => Option.fromNullishOr(blogs.get(userId))),
      blogByHandle: (handle) =>
        Effect.sync(() => {
          const userId = handles.get(handle)
          const blog = userId === undefined ? undefined : blogs.get(userId)
          return userId !== undefined && blog ? Option.some({ userId, blog }) : Option.none()
        }),
      saveBlog: (userId, settings) =>
        Effect.suspend(() => {
          const owner = handles.get(settings.handle)
          if (owner !== undefined && owner !== userId) return Effect.fail(new HandleTaken({ handle: settings.handle }))
          const before = blogs.get(userId)
          // A new handle frees the old one: the blog moves, and its old address stops working.
          if (before && before.handle !== settings.handle) handles.delete(before.handle)
          handles.set(settings.handle, userId)
          stamps.bump(`u:${userId}`, `h:${settings.handle}`, ...(before ? [`h:${before.handle}`] : []))
          const tweaks = settings.tweaks ?? before?.tweaks
          const saved = { ...settings, title: settings.title.trim(), description: settings.description.trim(), ...(tweaks ? { tweaks } : {}) }
          blogs.set(userId, saved)
          return Effect.succeed(saved)
        }),
      publish: (userId, draft, request, maxNewPerDay) =>
        Effect.suspend((): Effect.Effect<PublicationRecord, BlogNotSetUp | DraftChanged | NothingToPublish | SeriesNotFound | PublishRefused> => {
          if (!blogs.has(userId)) return Effect.fail(new BlogNotSetUp({ message: "Set up your blog before publishing." }))
          if (typeof request.seriesId === "string" && !seriesOf(userId).some((s) => s.seriesId === request.seriesId)) {
            return Effect.fail(new SeriesNotFound({ seriesId: request.seriesId }))
          }
          if (draft.version !== request.expectedVersion) return Effect.fail(new DraftChanged({ currentVersion: draft.version }))
          const title = draft.title.trim()
          if (!title) return Effect.fail(new NothingToPublish({ message: "Give the post a title before publishing." }))
          const blocks = draft.blocks.map(resolveBlock)
          if (!hasSomethingToRead(blocks)) {
            return Effect.fail(new NothingToPublish({ message: "Write something before publishing." }))
          }
          const now = new Date().toISOString()
          let e = posts.get(draft.postId)
          if (e && e.userId !== userId) return Effect.fail(new NothingToPublish({ message: "This post can't be published." }))
          if (!e) {
            if (maxNewPerDay !== undefined) {
              const since = dayAgo(now)
              const recent = (firstPublishes.get(userId) ?? []).filter((at) => at > since)
              if (recent.length >= maxNewPerDay) return Effect.fail(tooManyPosts(maxNewPerDay))
              firstPublishes.set(userId, [...recent, now])
            }
            const taken = new Set(own(userId).map(([, o]) => o.slug))
            e = { userId, slug: uniqueSlug(slugify(title), taken), publishedAt: now, live: true, themeId: null, seriesId: null, revisions: [] }
            posts.set(draft.postId, e)
            if (!postsOf.has(userId)) postsOf.set(userId, new Set())
            postsOf.get(userId)!.add(draft.postId)
          }
          // Back after being taken down: it keeps its address, and readers see the first publish date.
          e.live = true
          e.themeId = request.themeId
          if (request.seriesId !== undefined) e.seriesId = request.seriesId
          // Publishing again without editing replaces the last revision; only the latest few are kept.
          if (e.revisions[e.revisions.length - 1]?.draftVersion === draft.version) e.revisions.pop()
          stamps.bump(`u:${userId}`)
          e.revisions.push({
            revisionId: newId("rev_"), postId: draft.postId, title, tags: normalizeTags(draft.tags), blocks,
            themeId: request.themeId, createdAt: now, draftVersion: draft.version
          })
          if (e.revisions.length > MAX_REVISIONS_PER_POST) e.revisions.splice(0, e.revisions.length - MAX_REVISIONS_PER_POST)
          return Effect.succeed(record(draft.postId, e))
        }),
      listSeries: (userId) => Effect.sync(() => seriesOf(userId)),
      seriesBySlug: (userId, slug) => Effect.sync(() => Option.fromNullishOr(seriesOf(userId).find((s) => s.slug === slug))),
      createSeries: (userId, settings) =>
        Effect.suspend((): Effect.Effect<SeriesRecord, BlogNotSetUp | TooManySeries> => {
          if (!blogs.has(userId)) return Effect.fail(new BlogNotSetUp({ message: "Set up your blog before adding a series." }))
          const mine = seriesOf(userId)
          if (mine.length >= MAX_SERIES) return Effect.fail(new TooManySeries({ message: `A blog can have up to ${MAX_SERIES} series.` }))
          const title = settings.title.trim()
          const created: SeriesRecord = {
            seriesId: newId("ser_"), title, description: settings.description.trim(),
            slug: uniqueSlug(slugify(title), new Set(mine.map((s) => s.slug)))
          }
          seriesByUser.set(userId, [...mine, created])
          stamps.bump(`u:${userId}`)
          return Effect.succeed(created)
        }),
      saveSeries: (userId, seriesId, settings) =>
        Effect.suspend((): Effect.Effect<SeriesRecord, SeriesNotFound> => {
          const mine = seriesOf(userId)
          const found = mine.find((s) => s.seriesId === seriesId)
          if (!found) return Effect.fail(new SeriesNotFound({ seriesId }))
          const saved = { ...found, title: settings.title.trim(), description: settings.description.trim() }
          seriesByUser.set(userId, mine.map((s) => (s === found ? saved : s)))
          stamps.bump(`u:${userId}`)
          return Effect.succeed(saved)
        }),
      deleteSeries: (userId, seriesId) =>
        Effect.sync(() => {
          seriesByUser.set(userId, seriesOf(userId).filter((s) => s.seriesId !== seriesId))
          for (const [, e] of own(userId)) if (e.seriesId === seriesId) e.seriesId = null
          stamps.bump(`u:${userId}`)
        }),
      unpublish: (userId, postId) =>
        Effect.sync(() => {
          const e = posts.get(postId)
          if (e?.userId === userId) e.live = false
          stamps.bump(`u:${userId}`)
        }),
      forget: (userId, postId) =>
        Effect.sync(() => {
          if (posts.get(postId)?.userId === userId) { posts.delete(postId); postsOf.get(userId)?.delete(postId) }
          stamps.bump(`u:${userId}`)
        }),
      purge: (userId) =>
        Effect.sync(() => {
          const blog = blogs.get(userId)
          if (blog && handles.get(blog.handle) === userId) handles.delete(blog.handle)
          blogs.delete(userId)
          seriesByUser.delete(userId)
          for (const [id] of own(userId)) posts.delete(id)
          postsOf.delete(userId)
          firstPublishes.delete(userId)
          stamps.bump(`u:${userId}`, ...(blog ? [`h:${blog.handle}`] : []))
        }),
      listLive: (userId, limit) => Effect.sync(() => live(userId, limit)),
      liveBySlug: (userId, slug) =>
        Effect.sync(() => {
          const found = own(userId).find(([, e]) => e.live && e.slug === slug)
          return found ? Option.some({ publication: record(found[0], found[1]), revision: found[1].revisions[found[1].revisions.length - 1]! }) : Option.none()
        }),
      stamp: stamps.get,
      touch: (userId, handle) => Effect.sync(() => stamps.bump(`u:${userId}`, `h:${handle}`))
    })
  })
}
