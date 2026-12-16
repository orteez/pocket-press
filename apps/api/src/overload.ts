import { Effect } from "effect"
import { monitorEventLoopDelay } from "node:perf_hooks"

/**
 * The server is busy, not broken: the caller should try again shortly. Raised (as a defect, so no
 * handler signature changes) by the database layer and the gates below, and turned into a 503 or
 * 429 with a Retry-After header by the security middleware.
 */
export class Overloaded extends Error {
  readonly _tag = "Overloaded"
  readonly retryAfterSeconds: number
  readonly status: 429 | 503
  constructor(reason: string, retryAfterSeconds = 2, status: 429 | 503 = 503) {
    super(reason)
    this.retryAfterSeconds = retryAfterSeconds
    this.status = status
  }
}

/**
 * Run at most `running` things at once; up to `queue` more wait their turn; anything beyond that is
 * refused straight away (an Overloaded defect) instead of piling up in memory.
 */
export const makeGate = (running: number, queue: number, what: string, status: 429 | 503 = 503) => {
  let active = 0
  const waiters: Array<() => void> = []
  const acquire = (): Promise<void> | undefined => {
    if (active < running) { active++; return undefined }
    if (waiters.length >= queue) throw new Overloaded(`Too many ${what} at once`, 2, status)
    return new Promise<void>((resolve) => waiters.push(resolve))
  }
  const release = () => {
    const next = waiters.shift()
    if (next) next() // the permit passes straight to the next waiter
    else active--
  }
  return {
    get busy() { return active + waiters.length },
    run: <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
      Effect.suspend(() => {
        let wait: Promise<void> | undefined
        try { wait = acquire() } catch (e) { return Effect.die(e) }
        return (wait ? Effect.promise(() => wait!) : Effect.void).pipe(
          // acquireUseRelease so a request interrupted while waiting or running never leaks its permit
          Effect.andThen(Effect.suspend(() => effect)),
          Effect.onExit(() => Effect.sync(release))
        )
      })
  }
}

/** One gate per key (a user): `perKey` at a time, `queue` more waiting. Idle keys are forgotten. */
export const makeKeyedGate = (perKey: number, queue: number, what: string) => {
  const gates = new Map<string, { gate: ReturnType<typeof makeGate>; users: number }>()
  return <A, E, R>(key: string, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.suspend(() => {
      let entry = gates.get(key)
      if (!entry) gates.set(key, (entry = { gate: makeGate(perKey, queue, what, 429), users: 0 }))
      const e = entry
      e.users++
      return e.gate.run(effect).pipe(Effect.ensuring(Effect.sync(() => { if (--e.users === 0) gates.delete(key) })))
    })
}

/** Event-loop delay, sampled every 20 ms. Anything over `slowMs` in a 5 s window is logged. */
export const loopDelay = { lastMaxMs: 0, lastP99Ms: 0 }
export const watchEventLoop = (slowMs = 200, windowMs = 5000) => {
  const h = monitorEventLoopDelay({ resolution: 20 })
  h.enable()
  const timer = setInterval(() => {
    const max = h.max / 1e6
    loopDelay.lastMaxMs = Math.round(max)
    loopDelay.lastP99Ms = Math.round(h.percentile(99) / 1e6)
    if (max > slowMs) {
      console.warn(JSON.stringify({ level: "warn", msg: "event loop was blocked", maxMs: loopDelay.lastMaxMs, p99Ms: loopDelay.lastP99Ms, windowMs }))
    }
    h.reset()
  }, windowMs)
  timer.unref()
}
