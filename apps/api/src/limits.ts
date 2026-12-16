import { Config, Effect, Option } from "effect"
import { HttpServerRequest } from "effect/http"

/**
 * Shared guards against abuse by strangers: a sliding-window limiter whose memory cannot grow
 * without bound, the rule for which address a request "really" came from, and a gate on the
 * expensive password hashing so a flood of sign-ins can't starve everything else on the server.
 */

/**
 * Counts events per key in a rolling window. Expired events are swept on a timer-free schedule
 * (at most every `sweepEveryMs`), and the number of keys is capped: past it, the keys that have
 * been quiet longest are dropped, so a flood of made-up keys can't use unbounded memory.
 */
export class SlidingWindow {
  private readonly events = new Map<string, Array<number>>()
  private lastSweep = 0
  readonly windowMs: number
  readonly maxKeys: number
  private readonly sweepEveryMs: number
  constructor(windowMs: number, maxKeys = 50_000, sweepEveryMs = 30_000) {
    this.windowMs = windowMs
    this.maxKeys = maxKeys
    this.sweepEveryMs = sweepEveryMs
  }

  private sweep(now: number) {
    if (now - this.lastSweep < this.sweepEveryMs && this.events.size <= this.maxKeys) return
    this.lastSweep = now
    for (const [key, times] of this.events) {
      while (times.length > 0 && times[0]! <= now - this.windowMs) times.shift()
      if (times.length === 0) this.events.delete(key)
    }
    // Still too many keys in one window: forget the oldest, which are the ones least likely to matter.
    let excess = this.events.size - Math.floor(this.maxKeys * 0.9)
    if (excess > 0 && this.events.size > this.maxKeys) for (const key of this.events.keys()) { if (excess-- <= 0) break; this.events.delete(key) }
  }

  /** Events for this key in the window, and when the oldest one lapses (epoch ms). */
  peek(key: string, now: number): { count: number; oldest: number } {
    this.sweep(now)
    const times = this.events.get(key)
    if (!times) return { count: 0, oldest: now }
    while (times.length > 0 && times[0]! <= now - this.windowMs) times.shift()
    if (times.length === 0) { this.events.delete(key); return { count: 0, oldest: now } }
    return { count: times.length, oldest: times[0]! }
  }
  add(key: string, now: number) {
    const times = this.events.get(key)
    if (times) times.push(now)
    else this.events.set(key, [now])
  }
  /** Forget one event (a failed attempt that turned out fine). */
  remove(key: string) {
    const times = this.events.get(key)
    if (!times) return
    times.pop()
    if (times.length === 0) this.events.delete(key)
  }
  get size() { return this.events.size }
}

export interface Rule { readonly limiter: SlidingWindow; readonly key: string; readonly max: number }

/** Seconds until the first rule that is full lets one more through, or undefined when all have room. */
export const blockedFor = (rules: ReadonlyArray<Rule>, now: number): number | undefined => {
  let wait: number | undefined
  for (const { limiter, key, max } of rules) {
    const { count, oldest } = limiter.peek(key, now)
    if (count >= max) wait = Math.max(wait ?? 0, Math.ceil((oldest + limiter.windowMs - now) / 1000))
  }
  return wait
}
export const record = (rules: ReadonlyArray<Rule>, now: number) => { for (const r of rules) r.limiter.add(r.key, now) }

/**
 * Which address is this request from? Behind a proxy the socket is the proxy, and every header the
 * client sent can be made up. X-Forwarded-For is a list each proxy appends its peer to, so only the
 * entries the last N proxies added are believable: take the Nth from the right. With N = 0 (nothing
 * in front of us) the header is ignored completely.
 * TRUSTED_PROXY_HOPS sets N; on Railway (RAILWAY_ENVIRONMENT is set) it defaults to 1.
 */
export const clientOf = (request: Pick<HttpServerRequest.HttpServerRequest, "headers" | "remoteAddress">, hops: number): string => {
  const socket = Option.getOrElse(request.remoteAddress, () => "unknown")
  let ip = socket
  if (hops > 0) {
    const forwarded = String(request.headers["x-forwarded-for"] ?? "").split(",").map((s) => s.trim()).filter(Boolean)
    const seen = forwarded[forwarded.length - hops]
    if (seen) ip = seen
  }
  return normalizeIp(ip)
}

/** One bucket per IPv6 /64 (a single machine can use millions of addresses in it), and IPv4-mapped addresses as IPv4. */
export const normalizeIp = (raw: string): string => {
  let ip = raw.toLowerCase().slice(0, 64)
  if (ip.startsWith("::ffff:") && ip.includes(".")) return ip.slice(7)
  if (!ip.includes(":")) return ip
  ip = ip.replace(/%.*$/, "")
  const [head, tail] = ip.split("::")
  const groups = [...(head ? head.split(":") : []), ...Array(Math.max(0, 8 - (head ? head.split(":").length : 0) - (tail ? tail.split(":").length : 0))).fill("0"), ...(tail ? tail.split(":") : [])]
  return `${groups.slice(0, 4).map((g) => g || "0").join(":")}::/64`
}

export const trustedHops = Config.Int("TRUSTED_PROXY_HOPS").pipe(
  Config.option,
  Effect.flatMap((hops) => Option.isSome(hops) ? Effect.succeed(hops.value) : Config.option(Config.String("RAILWAY_ENVIRONMENT")).pipe(Effect.map((r) => (Option.isSome(r) ? 1 : 0)))),
  Effect.orElseSucceed(() => 0)
)

/** The address of the request being handled. */
export const makeClientIp = Effect.gen(function* () {
  const hops = yield* trustedHops
  return Effect.gen(function* () { return clientOf(yield* HttpServerRequest.HttpServerRequest, hops) })
})

/** Thrown when the queue for the gate is full. */
export class Busy extends Error {}

/**
 * Lets only a few expensive jobs (password hashing) run at once, and a bounded number wait.
 * Node runs them on its small thread pool, which also serves files and DNS: unchecked, a flood of
 * password attempts would make the whole server wait behind them.
 */
export class Gate {
  private running = 0
  private readonly waiting: Array<() => void> = []
  private readonly slots: number
  private readonly maxWaiting: number
  constructor(slots: number, maxWaiting: number) {
    this.slots = slots
    this.maxWaiting = maxWaiting
  }
  async run<A>(job: () => Promise<A>): Promise<A> {
    if (this.running >= this.slots) {
      if (this.waiting.length >= this.maxWaiting) throw new Busy("busy")
      await new Promise<void>((resolve) => this.waiting.push(resolve))
    } else this.running++
    try { return await job() } finally {
      const next = this.waiting.shift()
      if (next) next()
      else this.running--
    }
  }
}
