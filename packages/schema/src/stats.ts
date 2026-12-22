import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api"
import { Authentication } from "./auth.ts"

/**
 * Reader counts (docs/adr/0013-analytics.md): views per post per day and the name of the site a
 * reader came from, and nothing else. No visitors, no addresses, no cookies.
 */

/** How many days the writer's screen covers, today included. Days are UTC. */
export const VIEW_DAYS_SHOWN = 30
/** How long totals are kept; older ones are deleted. */
export const VIEW_DAYS_KEPT = 90
/** Named sites kept per post per day; the rest are counted together as `OTHER_SOURCE`. */
export const VIEW_SOURCES_PER_DAY = 20
/** Most-read posts listed on the screen. */
export const VIEW_POSTS_SHOWN = 100

/** The reader came from no other site we know of: typed, bookmarked, an app that doesn't say, or the blog itself. */
export const NO_SOURCE = ""
export const OTHER_SOURCE = "other"

export const DayViews = Schema.Struct({ day: Schema.String, views: Schema.Number })
export type DayViews = typeof DayViews.Type

/** `source` is a site's name, `NO_SOURCE` or `OTHER_SOURCE`. It comes from strangers: show it as text, never as a link. */
export const SourceViews = Schema.Struct({ source: Schema.String, views: Schema.Number })
export type SourceViews = typeof SourceViews.Type

export const PostViews = Schema.Struct({
  postId: Schema.String,
  title: Schema.String,
  views: Schema.Number,
  /** Days with views, newest first. */
  days: Schema.Array(DayViews),
  /** Most first. */
  sources: Schema.Array(SourceViews)
})
export type PostViews = typeof PostViews.Type

export const ReaderCounts = Schema.Struct({
  /** First day counted here (UTC, YYYY-MM-DD). */
  since: Schema.String,
  /** All views in the window, including posts beyond the ones listed. */
  total: Schema.Number,
  sources: Schema.Array(SourceViews),
  /** Most read first. */
  posts: Schema.Array(PostViews)
})
export type ReaderCounts = typeof ReaderCounts.Type

export class StatsApi extends HttpApiGroup.make("stats")
  .add(HttpApiEndpoint.get("read", "/stats", { success: ReaderCounts }))
  .middleware(Authentication)
{}
