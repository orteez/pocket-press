import { CurrentUser, PocketPressApi, VIEW_DAYS_SHOWN, VIEW_POSTS_SHOWN, type ReaderCounts, type SourceViews } from "@pocketpress/schema"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { PostStore } from "./PostStore.ts"
import { Publishing } from "./Publishing.ts"
import { firstDay, ViewCounter, type ViewRow } from "./Views.ts"

const add = (totals: Map<string, number>, key: string, views: number) => void totals.set(key, (totals.get(key) ?? 0) + views)
const mostFirst = (sources: Map<string, number>): Array<SourceViews> =>
  [...sources].map(([source, views]) => ({ source, views })).sort((a, b) => b.views - a.views || a.source.localeCompare(b.source))

/** The writer's totals, shaped for their screen. */
const summarize = (rows: ReadonlyArray<ViewRow>, since: string, titles: ReadonlyMap<string, string>): ReaderCounts => {
  let total = 0
  const sources = new Map<string, number>()
  const posts = new Map<string, { views: number; days: Map<string, number>; sources: Map<string, number> }>()
  for (const r of rows) {
    let post = posts.get(r.postId)
    if (!post) posts.set(r.postId, (post = { views: 0, days: new Map(), sources: new Map() }))
    total += r.views
    post.views += r.views
    add(sources, r.source, r.views)
    add(post.sources, r.source, r.views)
    add(post.days, r.day, r.views)
  }
  return {
    since, total, sources: mostFirst(sources),
    posts: [...posts].sort(([a, x], [b, y]) => y.views - x.views || a.localeCompare(b)).slice(0, VIEW_POSTS_SHOWN).map(([postId, p]) => ({
      postId, title: titles.get(postId) || "Untitled", views: p.views, sources: mostFirst(p.sources),
      days: [...p.days].map(([day, views]) => ({ day, views })).sort((a, b) => b.day.localeCompare(a.day))
    }))
  }
}

export const StatsHandlers = HttpApiBuilder.group(
  PocketPressApi,
  "stats",
  Effect.fn(function* (handlers) {
    const views = yield* ViewCounter
    const publishing = yield* Publishing
    const store = yield* PostStore
    return handlers.handleAll({
      read: () =>
        Effect.gen(function* () {
          const { userId } = yield* CurrentUser
          const since = firstDay(VIEW_DAYS_SHOWN)
          const [rows, drafts, live] = yield* Effect.all([views.read(userId, since), store.list(userId), publishing.listLive(userId)])
          // The title readers saw, where the post is still live.
          const titles = new Map([...drafts.map((d) => [d.postId, d.title] as const), ...live.map((p) => [p.publication.postId, p.publication.title] as const)])
          return summarize(rows, since, titles)
        })
    })
  })
)
