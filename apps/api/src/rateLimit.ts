import { Config, Effect } from "effect"

/**
 * A fixed-window counter per key (an account id). In memory, per process: it stops one account
 * from hammering the server, which is all it is for. Idle keys are dropped as windows end.
 */
export interface Limiter {
  /** 0 when allowed (and counted); otherwise how many seconds until the window ends. */
  readonly take: (key: string, now?: number) => number
}

export const makeLimiter = (max: number, windowMs: number): Limiter => {
  const windows = new Map<string, { start: number; count: number }>()
  let sweptAt = 0
  return {
    take: (key, now = Date.now()) => {
      if (now - sweptAt > windowMs) {
        sweptAt = now
        for (const [k, w] of windows) if (now - w.start >= windowMs) windows.delete(k)
      }
      const w = windows.get(key)
      if (!w || now - w.start >= windowMs) {
        windows.set(key, { start: now, count: 1 })
        return 0
      }
      if (w.count >= max) return Math.max(1, Math.ceil((w.start + windowMs - now) / 1000))
      w.count++
      return 0
    }
  }
}

const perMinute = (name: string, fallback: number) => Config.Int(name).pipe(Config.withDefault(fallback))

/** Requests per minute per account; operators can tune them (docs/deploying.md). */
export const writeLimiter = Effect.map(perMinute("WRITES_PER_MINUTE", 600), (n) => makeLimiter(n, 60_000))
export const readLimiter = Effect.map(perMinute("READS_PER_MINUTE", 1800), (n) => makeLimiter(n, 60_000))
export const mcpLimiter = Effect.map(perMinute("MCP_CALLS_PER_MINUTE", 120), (n) => makeLimiter(n, 60_000))
/** Publishing copies a whole post: its own, tighter limit. */
export const publishLimiter = Effect.map(perMinute("PUBLISHES_PER_MINUTE", 30), (n) => makeLimiter(n, 60_000))
/** A full download of the account: a few an hour is plenty. */
export const exportLimiter = Effect.map(perMinute("EXPORTS_PER_HOUR", 6), (n) => makeLimiter(n, 3_600_000))
