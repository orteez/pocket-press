import { Effect, type Exit } from "effect"

/**
 * A small in-process cache for what public blog pages are made of: a blog's identity, the digest of
 * its live posts, and finished pages. Everything public is requested by strangers in bulk, and each
 * render used to start from the store, so this is what keeps one popular (or hammered) blog from
 * costing a full load and render per request.
 *
 * - Bounded: least recently used entries go first once the byte budget is spent; an entry bigger
 *   than a quarter of it isn't kept at all (it's still rendered once for all requests waiting on it).
 * - Never stale for longer than `ttlMs`, and never stale at all for changes made through this process:
 *   an entry is only used while the stamp it was made under (see `PublishingShape.stamp`) is current.
 *   The stamp is read before rendering starts, so a change that lands mid-render makes that entry
 *   unusable at once rather than serving old pages for a whole TTL.
 * - Stampede-safe: N concurrent requests for the same missing entry render it once.
 */
interface Slot {
  readonly value: unknown
  readonly stamp: number
  readonly expires: number
  readonly bytes: number
}

class Lru {
  readonly slots = new Map<string, Slot>()
  used = 0
  readonly maxBytes: number
  readonly maxEntries: number
  constructor(maxBytes: number, maxEntries: number) {
    this.maxBytes = maxBytes
    this.maxEntries = maxEntries
  }

  get(key: string, stamp: number, now: number): Slot | undefined {
    const slot = this.slots.get(key)
    if (!slot) return undefined
    if (slot.stamp !== stamp || slot.expires <= now) {
      this.drop(key, slot)
      return undefined
    }
    // Most recently used goes last.
    this.slots.delete(key)
    this.slots.set(key, slot)
    return slot
  }

  set(key: string, slot: Slot) {
    const old = this.slots.get(key)
    if (old) this.drop(key, old)
    if (slot.bytes > this.maxBytes / 4) return
    this.slots.set(key, slot)
    this.used += slot.bytes
    for (const [k, s] of this.slots) {
      if (this.used <= this.maxBytes && this.slots.size <= this.maxEntries) break
      this.drop(k, s)
    }
  }

  private drop(key: string, slot: Slot) {
    this.slots.delete(key)
    this.used -= slot.bytes
  }
}

export interface BlogCacheOptions {
  readonly maxBytes: number
  readonly ttlMs: number
}

/** `BLOG_CACHE_MB` (default 64; 0 turns the cache off) and `BLOG_CACHE_SECONDS` (default 5), read from the environment. */
export const blogCacheOptions = (env: Record<string, string | undefined> = process.env): BlogCacheOptions => {
  const mb = Number(env.BLOG_CACHE_MB ?? 64)
  const seconds = Number(env.BLOG_CACHE_SECONDS ?? 5)
  return {
    maxBytes: Number.isFinite(mb) && mb >= 0 ? mb * 1024 * 1024 : 64 * 1024 * 1024,
    ttlMs: Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : 5000
  }
}

export class BlogCache {
  private readonly main: Lru
  /** "No blog at this address" answers, kept apart and counted by entries so a flood of made-up addresses can't push real pages out. */
  private readonly misses: Lru
  private readonly pending = new Map<string, Promise<Exit.Exit<unknown, unknown>>>()
  readonly options: BlogCacheOptions
  constructor(options: BlogCacheOptions) {
    this.options = options
    this.main = new Lru(options.maxBytes, 50_000)
    this.misses = new Lru(Number.MAX_SAFE_INTEGER, 2_000)
  }

  /** Bytes the cache holds (estimated), for tests and metrics. */
  get bytes() {
    return this.main.used
  }

  /**
   * The value for `key` made under `stamp`: from the cache while it's still good, else made by
   * `compute` (once, however many requests ask at the same time). `bytes` sizes what's kept;
   * `small` puts it in the bounded-by-count tier for tiny negative answers.
   */
  readonly through = <A, E, R>(
    key: string, stamp: number, compute: Effect.Effect<A, E, R>, bytes: (a: A) => number, small: (a: A) => boolean = () => false
  ): Effect.Effect<A, E, R> =>
    Effect.suspend(() => {
      if (this.options.maxBytes === 0 || this.options.ttlMs === 0) return compute
      const now = Date.now()
      const hit = this.main.get(key, stamp, now) ?? this.misses.get(key, stamp, now)
      if (hit) return Effect.succeed(hit.value as A)
      const id = `${stamp}|${key}`
      const waiting = this.pending.get(id)
      if (waiting) return Effect.flatMap(Effect.promise(() => waiting), (exit) => exit as Exit.Exit<A, E>)
      let settle!: (exit: Exit.Exit<A, E>) => void
      const done = new Promise<Exit.Exit<A, E>>((resolve) => { settle = resolve })
      this.pending.set(id, done)
      // Uninterruptible: the requests waiting on this render shouldn't all fail because the first client hung up.
      return Effect.uninterruptible(
        Effect.exit(compute).pipe(
          Effect.tap((exit) =>
            Effect.sync(() => {
              this.pending.delete(id)
              if (exit._tag === "Success") (small(exit.value) ? this.misses : this.main).set(key, { value: exit.value, stamp, expires: now + this.options.ttlMs, bytes: bytes(exit.value) + key.length * 2 + 100 })
              settle(exit)
            })
          ),
          Effect.flatMap((exit) => exit as Exit.Exit<A, E>)
        )
      ) as Effect.Effect<A, E, R>
    })
}
