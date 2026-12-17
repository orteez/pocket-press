import { ConfigProvider, Effect, Layer, Option } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Accounts, MAX_SESSIONS_PER_USER, RATE_LIMITS } from "../src/Accounts.ts"
import { ApiRoutes } from "../src/handlers.ts"
import { BlogAddress, BlogRoutes } from "../src/blog.ts"
import { LegalRoutes } from "../src/legal.ts"
import { Busy, clientOf, Gate, normalizeIp, SlidingWindow } from "../src/limits.ts"
import { Mailer } from "../src/Mailer.ts"
import { accountsLayer, stores } from "./layers.ts"

afterEach(() => void vi.useRealTimers())
const run = <A, E>(f: (a: typeof Accounts.Service) => Effect.Effect<A, E>) =>
  Effect.runPromise(Effect.flatMap(Effect.gen(function* () { return yield* Accounts }), f).pipe(Effect.provide(accountsLayer)))

describe("a stranger flooding sign-in cannot lock honest people out", () => {
  it("one address asking for many emails is stopped by its own limit, not the shared one", async () => {
    const out = await run((a) => Effect.gen(function* () {
      let blocked = 0
      for (let i = 0; i < 200; i++) if ((yield* Effect.exit(a.createSignInToken(`flood${i}@x.test`, undefined, "6.6.6.6")))._tag === "Failure") blocked++
      const honest = yield* Effect.exit(a.createSignInToken("honest@example.com", undefined, "1.1.1.1"))
      return { blocked, honest: honest._tag }
    }))
    expect(out.blocked).toBe(200 - RATE_LIMITS.perIp)
    expect(out.honest).toBe("Success")
  })

  it("someone using up their own requests for a victim's email does not stop the victim from another address", async () => {
    const out = await run((a) => Effect.gen(function* () {
      for (let i = 0; i < RATE_LIMITS.perEmail; i++) yield* a.createSignInToken("victim@example.com", undefined, "6.6.6.6")
      const attacker = yield* Effect.exit(a.createSignInToken("victim@example.com", undefined, "6.6.6.6"))
      const owner = yield* Effect.exit(a.createSignInToken("victim@example.com", undefined, "2.2.2.2"))
      return [attacker._tag, owner._tag]
    }))
    expect(out).toEqual(["Failure", "Success"])
  })

  it("wrong passwords from an attacker's address do not lock the owner out of password sign-in", async () => {
    const out = await run((a) => Effect.gen(function* () {
      const link = yield* a.createSignInToken("owner@example.com", "correct horse", "2.2.2.2")
      yield* a.signIn(link, "correct horse")
      for (let i = 0; i < RATE_LIMITS.passwordFailures + 3; i++) yield* Effect.exit(a.signInWithPassword("owner@example.com", `guess${i}`, "6.6.6.6"))
      const attacker = yield* Effect.flip(a.signInWithPassword("owner@example.com", "correct horse", "6.6.6.6"))
      const owner = yield* a.signInWithPassword("owner@example.com", "correct horse", "2.2.2.2")
      return [attacker._tag, owner.user.email]
    }))
    expect(out).toEqual(["RateLimited", "owner@example.com"])
  })

  it("keeps at most a bounded number of sessions per account", async () => {
    const out = await run((a) => Effect.gen(function* () {
      const first = yield* a.signInVerified("loop@example.com")
      for (let i = 0; i < MAX_SESSIONS_PER_USER + 5; i++) yield* a.signInVerified("loop@example.com")
      return Option.isSome(yield* a.session(first.session))
    }))
    expect(out).toBe(false)
  })
})

describe("limiter memory is bounded", () => {
  it("drops expired keys and caps the number of keys", () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const w = new SlidingWindow(1000, 100, 10)
    const now = Date.now()
    for (let i = 0; i < 10_000; i++) { w.peek(`k${i}`, now + i); w.add(`k${i}`, now + i) }
    expect(w.size).toBeLessThanOrEqual(110)
    w.peek("x", now + 100_000)
    expect(w.size).toBe(0)
  })
})

describe("which address a request came from", () => {
  const req = (xff: string | undefined, socket?: string) => ({ headers: xff === undefined ? {} : { "x-forwarded-for": xff }, remoteAddress: Option.fromNullishOr(socket) }) as any
  it("ignores X-Forwarded-For when nothing trusted is in front", () => {
    expect(clientOf(req("1.2.3.4", "9.9.9.9"), 0)).toBe("9.9.9.9")
    expect(clientOf(req("1.2.3.4"), 0)).toBe("unknown")
  })
  it("believes only what the last proxy appended, so a prefix the sender made up changes nothing", () => {
    expect(clientOf(req("7.7.7.7, 1.2.3.4", "10.0.0.1"), 1)).toBe("1.2.3.4")
    expect(clientOf(req("8.8.8.8, 7.7.7.7, 1.2.3.4", "10.0.0.1"), 1)).toBe("1.2.3.4")
    expect(clientOf(req(undefined, "10.0.0.1"), 1)).toBe("10.0.0.1")
  })
  it("treats an IPv6 /64 as one client", () => {
    expect(normalizeIp("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe(normalizeIp("2001:db8:1:2::1"))
    expect(normalizeIp("::ffff:1.2.3.4")).toBe("1.2.3.4")
  })
})

describe("expensive hashing is gated", () => {
  it("lets a few run and a short line wait, then turns the rest away", async () => {
    const gate = new Gate(2, 3)
    let release!: () => void
    const hold = new Promise<void>((r) => (release = r))
    const jobs = Array.from({ length: 5 }, () => gate.run(() => hold))
    await expect(gate.run(async () => 1)).rejects.toBeInstanceOf(Busy)
    release()
    await Promise.all(jobs)
    expect(await gate.run(async () => 2)).toBe(2)
  })
})

describe("the public report form and sign-in over HTTP", () => {
  const apps: Array<{ dispose: () => Promise<void> }> = []
  afterEach(async () => void (await Promise.all(apps.splice(0).map((a) => a.dispose()))))
  const makeApp = (env: Record<string, string> = {}) => {
    const config = ConfigProvider.layer(ConfigProvider.fromEnv({ env }))
    const app = HttpRouter.toWebHandler(
      Layer.mergeAll(ApiRoutes, BlogRoutes, LegalRoutes).pipe(Layer.provide([stores.pipe(Layer.provide(config)), BlogAddress.layer.pipe(Layer.provide(config)), Mailer.layerLog, HttpServer.layerServices, config])),
      { disableLogger: true }
    ) as unknown as { handler: (r: Request) => Promise<Response>; dispose: () => Promise<void> }
    apps.push(app)
    return (path: string, init: RequestInit) => app.handler(new Request(`http://pp.test${path}`, init))
  }
  const form = (body: Record<string, string>, ip: string) => ({
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": ip }, body: new URLSearchParams(body)
  })

  it("a made-up X-Forwarded-For does not buy more reports, and reports about no blog are refused", async () => {
    const call = makeApp() // no trusted proxy: the header means nothing
    const put = await call("/api/auth/link", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "amy@example.com" }) })
    const token = new URL(((await put.json()) as { devLink: string }).devLink).searchParams.get("signin")
    const v = await call("/api/auth/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) })
    const cookie = v.headers.get("set-cookie")!.split(";")[0]!
    await call("/api/blog", { method: "PUT", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ handle: "amy", title: "T", description: "D", themeId: "paper" }) })
    const codes: Array<number> = []
    for (let i = 0; i < 12; i++) codes.push((await call("/report", form({ blog: "amy", reason: "spam", details: "x" }, `7.7.7.${i}`))).status)
    expect(codes.filter((c) => c === 200)).toHaveLength(5)
    expect(codes.filter((c) => c === 429)).toHaveLength(7)
    expect((await call("/report", form({ blog: "nobody-here", reason: "spam", details: "x" }, "1.1.1.1"))).status).toBe(429) // still the same client
  })

  it("turns away a big body on a public form before reading it", async () => {
    const call = makeApp()
    const res = await call("/api/auth/link", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "a@b.co", pad: "x".repeat(200_000) }) })
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect(res.status).not.toBe(200)
    const report = await call("/report", form({ blog: "x", details: "y".repeat(200_000) }, "1.1.1.1"))
    expect(report.status).toBeGreaterThanOrEqual(400)
  })
})
