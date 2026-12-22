import { NO_SOURCE, OTHER_SOURCE, VIEW_DAYS_KEPT, VIEW_SOURCES_PER_DAY } from "@pocketpress/schema"
import { Context, Effect, Layer, Semaphore } from "effect"
import { isInternalHost } from "./hosts.ts"
import { BLOCKED_DOMAINS } from "./spam.ts"

/**
 * Reader counts (docs/adr/0013-analytics.md). Only totals exist: (writer, post, day, source, views).
 * Nothing about a reader is kept, not the address, not the browser; both headers read here are
 * looked at and dropped.
 */
export interface ViewRow {
  readonly userId: string
  readonly postId: string
  /** UTC, YYYY-MM-DD. */
  readonly day: string
  readonly source: string
  readonly views: number
}

export const dayOf = (now: number): string => new Date(now).toISOString().slice(0, 10)
/** The first day of a window of `days` days that ends today. */
export const firstDay = (days: number, now = Date.now()): string => dayOf(now - (days - 1) * 86_400_000)

// Obvious bots, by name. Libraries and command-line tools don't call themselves "Mozilla/", which browsers all do.
// ("Cubot" is a phone maker.)
const BOT = /(?<!cu)bot|crawl|spider|slurp|archiver|fetch|preview|headless|lighthouse|monitor|scrape|validator|feed|rss|facebookexternalhit|whatsapp/i
export const looksLikeBot = (userAgent: string | undefined): boolean =>
  userAgent === undefined || !userAgent.startsWith("Mozilla/") || BOT.test(userAgent)

/** The name of the site a `Referer` names: its host and nothing else. */
export const sourceOf = (referer: string | undefined, ownHost: string | undefined): string => {
  const url = referer === undefined ? null : URL.parse(referer)
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return NO_SOURCE
  const bare = (h: string) => h.replace(/\.$/, "").replace(/^www\./, "")
  const host = bare(url.hostname)
  // Only public site names: never an IP address (that could be a person's) or a machine on someone's own network.
  if (host.length > 100 || !/^[a-z0-9_-]+(\.[a-z0-9_-]+)+$/.test(host) || /^[\d.]+$/.test(host) || isInternalHost(host)) return NO_SOURCE
  if (ownHost !== undefined && host === bare(ownHost)) return NO_SOURCE
  for (const d of BLOCKED_DOMAINS) if (host === d || host.endsWith(`.${d}`)) return OTHER_SOURCE
  return host
}

/** Totals grouped by (writer, post, day), each with its sources. */
export type ViewTable = Map<string, { readonly userId: string; readonly postId: string; readonly day: string; readonly sources: Map<string, number> }>

const isNamed = (source: string) => source !== NO_SOURCE && source !== OTHER_SOURCE
const keyOf = (r: Pick<ViewRow, "userId" | "postId" | "day">) => `${r.userId}\n${r.postId}\n${r.day}`

/**
 * Add a row to a table: a post keeps `VIEW_SOURCES_PER_DAY` named sites a day, and views from
 * any further one are counted as "other". Returns how many entries the table grew by.
 */
export const addView = (table: ViewTable, row: ViewRow): number => {
  const key = keyOf(row)
  let entry = table.get(key)
  if (!entry) table.set(key, (entry = { userId: row.userId, postId: row.postId, day: row.day, sources: new Map() }))
  let source = row.source
  if (!entry.sources.has(source) && isNamed(source) && [...entry.sources.keys()].filter(isNamed).length >= VIEW_SOURCES_PER_DAY) source = OTHER_SOURCE
  const before = entry.sources.get(source)
  entry.sources.set(source, (before ?? 0) + row.views)
  return before === undefined ? 1 : 0
}

export const rowsOf = (table: ViewTable): Array<ViewRow> =>
  [...table.values()].flatMap(({ userId, postId, day, sources }) => [...sources].map(([source, views]) => ({ userId, postId, day, source, views })))

export interface ViewStoreShape {
  /** Add these views to the totals, holding each post to its sources per day. */
  readonly add: (rows: ReadonlyArray<ViewRow>) => Effect.Effect<void>
  /** The writer's totals from `since` on. */
  readonly list: (userId: string, since: string) => Effect.Effect<ReadonlyArray<ViewRow>>
  /** The post was deleted: its counts go too. */
  readonly forgetPost: (userId: string, postId: string) => Effect.Effect<void>
  readonly purge: (userId: string) => Effect.Effect<void>
  /** Delete totals from before this day. */
  readonly prune: (before: string) => Effect.Effect<void>
}

export class ViewStore extends Context.Service<ViewStore, ViewStoreShape>()("pocketpress/ViewStore") {
  static readonly layerMemory = Layer.sync(ViewStore, () => {
    const table: ViewTable = new Map()
    const drop = (match: (e: { userId: string; postId: string; day: string }) => boolean) =>
      Effect.sync(() => { for (const [k, e] of table) if (match(e)) table.delete(k) })
    return ViewStore.of({
      add: (rows) => Effect.sync(() => { for (const r of rows) addView(table, r) }),
      list: (userId, since) => Effect.sync(() => rowsOf(table).filter((r) => r.userId === userId && r.day >= since)),
      forgetPost: (userId, postId) => drop((e) => e.userId === userId && e.postId === postId),
      purge: (userId) => drop((e) => e.userId === userId),
      prune: (before) => drop((e) => e.day < before)
    })
  })
}

/** How often the totals held in memory are written to the store. */
export const VIEW_FLUSH_MS = 60_000
/** Most (post, day, source) entries waiting to be written; past it new ones are dropped until the next write. */
export const MAX_PENDING_VIEWS = 10_000
/** A post deleted while a page view of it was being served stays uncounted for this long. */
const FORGOTTEN_MS = 5 * 60_000

export interface ViewCounterShape {
  /** Count one view. Only touches memory, so a public request never writes to the database. */
  readonly record: (userId: string, postId: string, source: string) => Effect.Effect<void>
  /** Write what's waiting to the store, and delete totals past their keeping time. */
  readonly flush: Effect.Effect<void>
  /** The writer's totals from `since` on, views not yet written included. */
  readonly read: (userId: string, since: string) => Effect.Effect<ReadonlyArray<ViewRow>>
  readonly forgetPost: (userId: string, postId: string) => Effect.Effect<void>
  readonly purge: (userId: string) => Effect.Effect<void>
}

/** Counts views in memory and writes them out once a minute, and when the server stops. Needs a ViewStore. */
export class ViewCounter extends Context.Service<ViewCounter, ViewCounterShape>()("pocketpress/ViewCounter") {
  static readonly layer = Layer.effect(
    ViewCounter,
    Effect.gen(function* () {
      const store = yield* ViewStore
      let pending: ViewTable = new Map()
      let size = 0
      let prunedOn = ""
      const forgotten = new Map<string, number>() // "userId\npostId" or "userId" -> until
      const lock = Semaphore.makeUnsafe(1)
      const locked = lock.withPermits(1)

      const keep = (row: ViewRow) => {
        const entry = pending.get(keyOf(row))
        if (size >= MAX_PENDING_VIEWS && !entry?.sources.has(row.source)) return
        size += addView(pending, row)
      }
      const drop = (mark: string, match: (e: { userId: string; postId: string }) => boolean) => {
        const now = Date.now()
        for (const [k, until] of forgotten) if (until <= now) forgotten.delete(k)
        forgotten.set(mark, now + FORGOTTEN_MS)
        for (const [k, e] of pending) if (match(e)) { size -= e.sources.size; pending.delete(k) }
      }
      const gone = (key: string) => (forgotten.get(key) ?? 0) > Date.now()

      const flush = Effect.uninterruptible(locked(Effect.gen(function* () {
        const rows = rowsOf(pending)
        pending = new Map()
        size = 0
        if (rows.length > 0) {
          yield* store.add(rows).pipe(
            // A database that's down loses nothing yet: the counts wait (bounded) for the next try.
            Effect.catchCause((cause) => Effect.suspend(() => {
              for (const r of rows) keep(r)
              return Effect.logWarning("Couldn't save reader counts; trying again later", cause)
            }))
          )
        }
        const today = dayOf(Date.now())
        if (prunedOn !== today) {
          yield* store.prune(firstDay(VIEW_DAYS_KEPT)).pipe(
            Effect.tap(() => Effect.sync(() => { prunedOn = today })),
            Effect.catchCause((cause) => Effect.logWarning("Couldn't delete old reader counts", cause))
          )
        }
      })))

      // Finalizers run last-first: the timer stops, then what's left is written.
      yield* Effect.addFinalizer(() => flush)
      yield* Effect.forkScoped(Effect.forever(Effect.andThen(Effect.sleep(VIEW_FLUSH_MS), flush)))

      return ViewCounter.of({
        record: (userId, postId, source) =>
          Effect.sync(() => {
            if (gone(userId) || gone(`${userId}\n${postId}`)) return
            keep({ userId, postId, day: dayOf(Date.now()), source, views: 1 })
          }),
        flush,
        read: (userId, since) =>
          locked(Effect.map(store.list(userId, since), (stored) => {
            const table: ViewTable = new Map()
            for (const r of stored) addView(table, r)
            for (const r of rowsOf(pending)) if (r.userId === userId && r.day >= since) addView(table, r)
            return rowsOf(table)
          })),
        forgetPost: (userId, postId) =>
          locked(Effect.suspend(() => {
            drop(`${userId}\n${postId}`, (e) => e.userId === userId && e.postId === postId)
            return store.forgetPost(userId, postId)
          })),
        purge: (userId) =>
          locked(Effect.suspend(() => {
            drop(userId, (e) => e.userId === userId)
            return store.purge(userId)
          }))
      })
    })
  )
}
