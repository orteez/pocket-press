import { Effect, Option } from "effect"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Accounts, RATE_LIMITS } from "../src/Accounts.ts"
import { parseAllowlist } from "../src/auth.ts"

const run = <A, E>(f: (a: typeof Accounts.Service) => Effect.Effect<A, E>) =>
  Effect.runPromise(Effect.flatMap(Effect.gen(function* () { return yield* Accounts }), f).pipe(Effect.provide(Accounts.layerMemory)))

afterEach(() => void vi.useRealTimers())

describe("sign-in links", () => {
  it("signs in once per link and creates the user once", async () => {
    const out = await run((a) => Effect.gen(function* () {
      const t1 = yield* a.createSignInToken(" Writer@Example.com ")
      const first = yield* a.signIn(t1)
      const reuse = yield* Effect.flip(a.signIn(t1))
      const t2 = yield* a.createSignInToken("writer@example.com")
      const second = yield* a.signIn(t2)
      return { first, reuse, second }
    }))
    expect(out.first.user.email).toBe("writer@example.com")
    expect(out.reuse._tag).toBe("InvalidSignInLink")
    expect(out.second.user.userId).toBe(out.first.user.userId)
    expect(out.second.session).not.toBe(out.first.session)
  })

  it("rejects unknown and expired links", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const out = await run((a) => Effect.gen(function* () {
      const bogus = yield* Effect.flip(a.signIn("nope"))
      const t = yield* a.createSignInToken("a@example.com")
      vi.setSystemTime(Date.now() + 16 * 60_000)
      const late = yield* Effect.flip(a.signIn(t))
      return [bogus._tag, late._tag]
    }))
    expect(out).toEqual(["InvalidSignInLink", "InvalidSignInLink"])
  })

  it("rate-limits requests per email, then lets them through after the window", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const out = await run((a) => Effect.gen(function* () {
      for (let i = 0; i < RATE_LIMITS.perEmail; i++) yield* a.createSignInToken("a@example.com")
      const limited = yield* Effect.flip(a.createSignInToken("A@example.com"))
      const other = yield* Effect.result(a.createSignInToken("b@example.com"))
      vi.setSystemTime(Date.now() + RATE_LIMITS.windowMs + 1)
      const later = yield* Effect.result(a.createSignInToken("a@example.com"))
      return { limited, other: other._tag, later: later._tag }
    }))
    expect(out.limited._tag).toBe("RateLimited")
    expect(out.limited.retryAfterSeconds).toBeGreaterThan(0)
    expect(out.other).toBe("Success")
    expect(out.later).toBe("Success")
  })
})

describe("sessions", () => {
  it("resolves a live session and forgets an ended one", async () => {
    const out = await run((a) => Effect.gen(function* () {
      const { session, user } = yield* a.signIn(yield* a.createSignInToken("a@example.com"))
      const live = yield* a.session(session)
      yield* a.endSession(session)
      const ended = yield* a.session(session)
      const junk = yield* a.session("junk")
      return { user, live, ended, junk }
    }))
    expect(Option.getOrThrow(out.live)).toEqual(out.user)
    expect(Option.isNone(out.ended)).toBe(true)
    expect(Option.isNone(out.junk)).toBe(true)
  })

  it("expires sessions after 30 days", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const out = await run((a) => Effect.gen(function* () {
      const { session } = yield* a.signIn(yield* a.createSignInToken("a@example.com"))
      vi.setSystemTime(Date.now() + 31 * 24 * 3600_000)
      return yield* a.session(session)
    }))
    expect(Option.isNone(out)).toBe(true)
  })
})

describe("SIGN_IN_ALLOWLIST", () => {
  it("allows everyone when empty, else listed emails and @domains", () => {
    expect(parseAllowlist("")("x@y.z")).toBe(true)
    const allow = parseAllowlist(" Me@Example.com , @team.org")
    expect(allow("me@example.com")).toBe(true)
    expect(allow("someone@team.org")).toBe(true)
    expect(allow("someone@notteam.org")).toBe(false)
    expect(allow("other@example.com")).toBe(false)
  })
})
