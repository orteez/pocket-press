import {
  BlogNotSetUp, DraftChanged, HandleTaken, NothingToPublish, normalizeTags, plainText, resolveBlock, slugify, uniqueSlug,
  type BlogSettings, type PostDraft, type Publication, type PublishRequest, type Revision
} from "@pocketpress/schema"
import { Context, Effect, Layer, Option } from "effect"
import { randomBytes } from "node:crypto"

/** A publication as stored; the handler adds its public URL. */
export type PublicationRecord = Omit<Publication, "url">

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
    request: PublishRequest
  ) => Effect.Effect<PublicationRecord, BlogNotSetUp | DraftChanged | NothingToPublish>
  /** Take a post off the blog. It keeps its slug for when it's published again. */
  readonly unpublish: (userId: string, postId: string) => Effect.Effect<void>
  /** The post was deleted: forget it and its revisions. */
  readonly forget: (userId: string, postId: string) => Effect.Effect<void>
  /** The writer's live posts, newest first (by first publish). */
  readonly listLive: (userId: string) => Effect.Effect<ReadonlyArray<Published>>
  readonly liveBySlug: (userId: string, slug: string) => Effect.Effect<Option.Option<Published>>
}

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
      revisions: Array<Revision>
    }
    const posts = new Map<string, Entry>() // postId ->

    const record = (postId: string, e: Entry): PublicationRecord => {
      const r = e.revisions[e.revisions.length - 1]!
      return {
        postId, revisionId: r.revisionId, slug: e.slug, title: r.title, tags: r.tags, themeId: r.themeId,
        publishedAt: e.publishedAt, updatedAt: r.createdAt, draftVersion: r.draftVersion
      }
    }
    const live = (userId: string): Array<Published> =>
      [...posts].filter(([, e]) => e.userId === userId && e.live)
        .map(([id, e]) => ({ publication: record(id, e), revision: e.revisions[e.revisions.length - 1]! }))
        .sort((a, b) => b.publication.publishedAt.localeCompare(a.publication.publishedAt))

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
          const saved = { ...settings, title: settings.title.trim(), description: settings.description.trim() }
          blogs.set(userId, saved)
          return Effect.succeed(saved)
        }),
      publish: (userId, draft, request) =>
        Effect.suspend((): Effect.Effect<PublicationRecord, BlogNotSetUp | DraftChanged | NothingToPublish> => {
          if (!blogs.has(userId)) return Effect.fail(new BlogNotSetUp({ message: "Set up your blog before publishing." }))
          if (draft.version !== request.expectedVersion) return Effect.fail(new DraftChanged({ currentVersion: draft.version }))
          const title = draft.title.trim()
          if (!title) return Effect.fail(new NothingToPublish({ message: "Give the post a title before publishing." }))
          const blocks = draft.blocks.map(resolveBlock)
          if (!blocks.some((b) => b.type !== "divider" && plainText(b.content).trim())) {
            return Effect.fail(new NothingToPublish({ message: "Write something before publishing." }))
          }
          const now = new Date().toISOString()
          let e = posts.get(draft.postId)
          if (e && e.userId !== userId) return Effect.fail(new NothingToPublish({ message: "This post can't be published." }))
          if (!e) {
            const taken = new Set([...posts.values()].filter((o) => o.userId === userId).map((o) => o.slug))
            e = { userId, slug: uniqueSlug(slugify(title), taken), publishedAt: now, live: true, themeId: null, revisions: [] }
            posts.set(draft.postId, e)
          }
          // Back after being taken down: it keeps its address, and readers see the first publish date.
          e.live = true
          e.themeId = request.themeId
          e.revisions.push({
            revisionId: newId("rev_"), postId: draft.postId, title, tags: normalizeTags(draft.tags), blocks,
            themeId: request.themeId, createdAt: now, draftVersion: draft.version
          })
          return Effect.succeed(record(draft.postId, e))
        }),
      unpublish: (userId, postId) =>
        Effect.sync(() => {
          const e = posts.get(postId)
          if (e?.userId === userId) e.live = false
        }),
      forget: (userId, postId) =>
        Effect.sync(() => {
          if (posts.get(postId)?.userId === userId) posts.delete(postId)
        }),
      listLive: (userId) => Effect.sync(() => live(userId)),
      liveBySlug: (userId, slug) => Effect.sync(() => Option.fromNullishOr(live(userId).find((p) => p.publication.slug === slug)))
    })
  })
}
