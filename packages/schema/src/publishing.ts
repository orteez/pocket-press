import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api"
import { Authentication } from "./auth.ts"
import { SlowDown } from "./limits.ts"
import { ResolvedBlock } from "./content.ts"
import { PostNotFound } from "./posts.ts"
import { Tags } from "./tags.ts"

/** The built-in themes (README §2.3). Their tokens and CSS live in packages/renderer. */
export const ThemeId = Schema.Literals(["paper", "plain", "night"])
export type ThemeId = typeof ThemeId.Type
export const DEFAULT_THEME: ThemeId = "paper"

/** Handles become subdomains (`handle.<blog domain>`), so they follow hostname rules. */
export const HANDLE_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,28}[a-z0-9])$/

/**
 * Names nobody can claim, not even an admin: they're hosts, protocols or routes the platform
 * itself relies on (mail, DNS, the app, sign-in), or words that read as "no one" (null, me).
 */
export const INFRASTRUCTURE_HANDLES: ReadonlySet<string> = new Set([
  "www", "api", "app", "mcp", "mail", "email", "smtp", "imap", "pop", "pop3", "ftp", "ns", "ns1", "ns2", "dns", "mx",
  "vpn", "webmail", "autodiscover", "autoconfig", "cdn", "static", "assets", "media", "images", "img", "files",
  "localhost", "admin", "administrator", "root", "staging", "feed", "feeds", "rss", "atom", "sitemap",
  "login", "signin", "signup", "auth", "oauth", "sso", "account", "accounts", "register", "settings", "dashboard",
  "billing", "pay", "payments", "secure", "abuse", "security", "postmaster", "webmaster", "hostmaster",
  "noreply", "no-reply", "me", "user", "users", "null", "undefined", "anonymous", "nobody", "everyone", "all",
  "invite", "invites"
])

/**
 * Names that speak for the service: only an admin (ADMIN_EMAILS) can use them, for the service's
 * own blog (`docs` for technical releases, `blog` for news, ...).
 */
export const OFFICIAL_HANDLES: ReadonlySet<string> = new Set([
  "docs", "blog", "blogs", "help", "support", "status", "about", "team", "staff", "official", "pocketpress",
  "pocket-press", "write", "writer", "news", "changelog", "releases", "legal", "terms", "privacy", "contact",
  "press", "info", "hello", "dev", "test"
])

/** Every name an ordinary writer can't take. */
export const RESERVED_HANDLES: ReadonlySet<string> = new Set([...INFRASTRUCTURE_HANDLES, ...OFFICIAL_HANDLES])

/** The shape of a handle, whatever it's called. */
export const isHandleFormat = (handle: string): boolean => HANDLE_PATTERN.test(handle) && !handle.includes("--")

/** Whether a blog with this handle can be reached on a subdomain (everything but infrastructure). */
export const isServableHandle = (handle: string): boolean => isHandleFormat(handle) && !INFRASTRUCTURE_HANDLES.has(handle)

/** Whether a writer can claim the handle; admins may also take the official names. */
export const isValidHandle = (handle: string, o: { admin?: boolean } = {}): boolean =>
  isServableHandle(handle) && (o.admin === true || !OFFICIAL_HANDLES.has(handle))

/** Format only. Reserved names are decided where the writer is known (see HandleReserved). */
export const Handle = Schema.String.check(
  Schema.makeFilter((s: string) =>
    isHandleFormat(s) ? undefined : "3 to 30 lowercase letters, digits or single dashes, not starting or ending with a dash"
  )
)

/** An accent colour as `#rrggbb`. Nothing else, because it goes into the blog's stylesheet. */
export const ACCENT_PATTERN = /^#[0-9a-fA-F]{6}$/

/**
 * A blog's changes to its theme (docs/adr/0012). Only the accent colour, which is free; the paid
 * tweaks aren't built, and unknown ones are dropped.
 */
export const Tweaks = Schema.Struct({
  /** Left out: the theme's own. A theme it can't be read on gets a lighter or darker shade. */
  accent: Schema.optional(Schema.String.check(Schema.isPattern(ACCENT_PATTERN)))
})
export type Tweaks = typeof Tweaks.Type

export const BlogSettings = Schema.Struct({
  handle: Handle,
  title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80)),
  description: Schema.String.check(Schema.isMaxLength(280)),
  themeId: ThemeId,
  /** Left out when saving: unchanged, so an app that doesn't know tweaks keeps them. `{}` clears. */
  tweaks: Schema.optional(Tweaks)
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

/** A name kept for the service, or one that would shadow the app's own address. */
export class HandleReserved extends Schema.TaggedError<HandleReserved>()(
  "HandleReserved",
  { handle: Schema.String, official: Schema.Boolean },
  { httpApiStatus: 403 }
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

/**
 * New accounts (README §9) are held to a few limits, so one spam wave can't get the shared blog
 * domain blocklisted. They're server rules; the numbers live here for the messages and tests.
 */
export const NEW_ACCOUNT_DAYS = 14
/** Posts a new account can put on its blog for the first time in any 24 hours. Updates don't count. */
export const NEW_ACCOUNT_POSTS_PER_DAY = 5
/** Outbound links a new account's post can hold. */
export const NEW_ACCOUNT_MAX_LINKS = 5

/** The spam checks refused this. `message` is written for the writer. */
export class PublishRefused extends Schema.TaggedError<PublishRefused>()(
  "PublishRefused",
  {
    reason: Schema.Literals(["too-many-posts", "too-many-links", "link-density", "blocked-domain", "shortener", "images-uploading", "too-many-images"]),
    message: Schema.String
  },
  { httpApiStatus: 422 }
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
      error: [HandleTaken, HandleReserved, PublishRefused]
    }),
    /** Every published post of the writer's. */
    HttpApiEndpoint.get("listPublished", "/published", { success: Schema.Array(Publication) }),
    HttpApiEndpoint.post("publish", "/posts/:postId/publish", {
      params: { postId: Schema.String },
      payload: PublishRequest,
      success: Publication,
      error: [PostNotFound, BlogNotSetUp, DraftChanged, NothingToPublish, SeriesNotFound, PublishRefused, SlowDown]
    }),
    HttpApiEndpoint.get("listSeries", "/series", { success: Schema.Array(Series) }),
    HttpApiEndpoint.post("createSeries", "/series", {
      payload: SeriesSettings,
      success: Series,
      error: [BlogNotSetUp, TooManySeries, PublishRefused]
    }),
    HttpApiEndpoint.put("saveSeries", "/series/:seriesId", {
      params: { seriesId: Schema.String },
      payload: SeriesSettings,
      success: Series,
      error: [SeriesNotFound, PublishRefused]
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
