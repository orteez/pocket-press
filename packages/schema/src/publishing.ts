import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api"
import { Authentication } from "./auth.ts"
import { ResolvedBlock } from "./content.ts"
import { PostNotFound } from "./posts.ts"
import { Tags } from "./tags.ts"

/** The built-in themes (README §2.3). Their tokens and CSS live in packages/renderer. */
export const ThemeId = Schema.Literals(["paper", "plain", "night"])
export type ThemeId = typeof ThemeId.Type
export const DEFAULT_THEME: ThemeId = "paper"

/** Handles become subdomains (`handle.<blog domain>`), so they follow hostname rules. */
export const HANDLE_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,28}[a-z0-9])$/

/** Names a blog can't take: they'd look official or collide with the platform's own hosts. */
export const RESERVED_HANDLES: ReadonlySet<string> = new Set([
  "www", "api", "app", "mcp", "admin", "administrator", "root", "blog", "blogs", "mail", "email", "smtp",
  "help", "support", "status", "assets", "static", "cdn", "media", "images", "img", "files", "docs",
  "about", "login", "signin", "signup", "account", "accounts", "billing", "pay", "security", "abuse",
  "official", "staff", "team", "pocketpress", "pocket-press", "write", "writer", "dev", "test", "staging"
])

export const isValidHandle = (handle: string): boolean =>
  HANDLE_PATTERN.test(handle) && !handle.includes("--") && !RESERVED_HANDLES.has(handle)

export const Handle = Schema.String.check(
  Schema.makeFilter((s: string) =>
    isValidHandle(s) ? undefined : "3 to 30 lowercase letters, digits or single dashes, not starting or ending with a dash"
  )
)

export const BlogSettings = Schema.Struct({
  handle: Handle,
  title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80)),
  description: Schema.String.check(Schema.isMaxLength(280)),
  themeId: ThemeId
})
export type BlogSettings = typeof BlogSettings.Type

/** A writer's blog. Each writer has at most one. */
export const Blog = Schema.Struct({
  ...BlogSettings.fields,
  /** Where readers find it: the blog's subdomain, or `<server>/@handle` without a blog domain. */
  url: Schema.String
})
export type Blog = typeof Blog.Type

/** A blog can have this many series. */
export const MAX_SERIES = 50

export const SeriesSettings = Schema.Struct({
  title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80)),
  description: Schema.String.check(Schema.isMaxLength(280))
})
export type SeriesSettings = typeof SeriesSettings.Type

/**
 * A run of related posts, read in order. Its posts are the live ones that were published into
 * it, oldest first (so "Part 2 of 5" needs no manual ordering).
 */
export const Series = Schema.Struct({
  seriesId: Schema.String,
  /** Fixed when the series is created, so its address never changes. */
  slug: Schema.String,
  ...SeriesSettings.fields,
  url: Schema.String,
  /** Live posts in it. A series with none isn't shown to readers. */
  postCount: Schema.Number
})
export type Series = typeof Series.Type

/**
 * One post's publishing state. Public pages render only from the latest revision, a frozen
 * copy of the chosen versions made when the writer pressed Publish, never from the live draft.
 */
export const Publication = Schema.Struct({
  postId: Schema.String,
  revisionId: Schema.String,
  /** Fixed at first publish, so the post's address never changes. */
  slug: Schema.String,
  url: Schema.String,
  title: Schema.String,
  tags: Tags,
  /** The post's own theme, if it overrides the blog's. */
  themeId: Schema.NullOr(ThemeId),
  /** The series it belongs to on the blog, set when publishing. */
  seriesId: Schema.NullOr(Schema.String),
  /** When it first went out (readers' date). */
  publishedAt: Schema.String,
  /** When the latest revision was made. */
  updatedAt: Schema.String,
  /** The draft version the latest revision was made from; a higher draft version means unpublished edits. */
  draftVersion: Schema.Number
})
export type Publication = typeof Publication.Type

/** An immutable snapshot of a published post. */
export const Revision = Schema.Struct({
  revisionId: Schema.String,
  postId: Schema.String,
  title: Schema.String,
  tags: Tags,
  blocks: Schema.Array(ResolvedBlock),
  themeId: Schema.NullOr(ThemeId),
  createdAt: Schema.String,
  draftVersion: Schema.Number
})
export type Revision = typeof Revision.Type

export const PublishRequest = Schema.Struct({
  /**
   * The draft version the writer reviewed. If the server's draft has moved on (another device
   * or an assistant changed it), publishing is refused rather than putting out unseen text.
   */
  expectedVersion: Schema.Number,
  /** null: use the blog's theme. */
  themeId: Schema.NullOr(ThemeId),
  /** The series to put the post in; null takes it out of its series. Left out: unchanged. */
  seriesId: Schema.optional(Schema.NullOr(Schema.String))
})
export type PublishRequest = typeof PublishRequest.Type

export class HandleTaken extends Schema.TaggedError<HandleTaken>()(
  "HandleTaken",
  { handle: Schema.String },
  { httpApiStatus: 409 }
) {}

export class BlogNotSetUp extends Schema.TaggedError<BlogNotSetUp>()(
  "BlogNotSetUp",
  { message: Schema.String },
  { httpApiStatus: 409 }
) {}

export class SeriesNotFound extends Schema.TaggedError<SeriesNotFound>()(
  "SeriesNotFound",
  { seriesId: Schema.String },
  { httpApiStatus: 404 }
) {}

export class TooManySeries extends Schema.TaggedError<TooManySeries>()(
  "TooManySeries",
  { message: Schema.String },
  { httpApiStatus: 400 }
) {}

export class DraftChanged extends Schema.TaggedError<DraftChanged>()(
  "DraftChanged",
  { currentVersion: Schema.Number },
  { httpApiStatus: 409 }
) {}

export class NothingToPublish extends Schema.TaggedError<NothingToPublish>()(
  "NothingToPublish",
  { message: Schema.String },
  { httpApiStatus: 400 }
) {}

export class PublishingApi extends HttpApiGroup.make("publishing")
  .add(
    /** The writer's blog, or null before they set one up. */
    HttpApiEndpoint.get("getBlog", "/blog", { success: Schema.NullOr(Blog) }),
    HttpApiEndpoint.put("saveBlog", "/blog", {
      payload: BlogSettings,
      success: Blog,
      error: HandleTaken
    }),
    /** Every published post of the writer's. */
    HttpApiEndpoint.get("listPublished", "/published", { success: Schema.Array(Publication) }),
    HttpApiEndpoint.post("publish", "/posts/:postId/publish", {
      params: { postId: Schema.String },
      payload: PublishRequest,
      success: Publication,
      error: [PostNotFound, BlogNotSetUp, DraftChanged, NothingToPublish, SeriesNotFound]
    }),
    HttpApiEndpoint.get("listSeries", "/series", { success: Schema.Array(Series) }),
    HttpApiEndpoint.post("createSeries", "/series", {
      payload: SeriesSettings,
      success: Series,
      error: [BlogNotSetUp, TooManySeries]
    }),
    HttpApiEndpoint.put("saveSeries", "/series/:seriesId", {
      params: { seriesId: Schema.String },
      payload: SeriesSettings,
      success: Series,
      error: SeriesNotFound
    }),
    /** Delete a series. Its posts stay published, just not in a series. */
    HttpApiEndpoint.delete("deleteSeries", "/series/:seriesId", {
      params: { seriesId: Schema.String },
      success: HttpApiSchema.NoContent
    }),
    /** Take a post off the blog. Its address is kept for when it comes back. */
    HttpApiEndpoint.delete("unpublish", "/posts/:postId/publish", {
      params: { postId: Schema.String },
      success: HttpApiSchema.NoContent
    })
  )
  .middleware(Authentication)
{}
