import { Effect, Option } from "effect"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Accounts, RATE_LIMITS } from "../src/Accounts.ts"
import { accountsLayer } from "./layers.ts"
import { parseAllowlist } from "../src/auth.ts"

const run = <A, E>(f: (a: typeof Accounts.Service) => Effect.Effect<A, E>) =>
  Effect.runPromise(Effect.flatMap(Effect.gen(function* () { return yield* Accounts }), f).pipe(Effect.provide(accountsLayer)))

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

describe("passwords", () => {
  it("makes an account from the emailed link, then signs in with the password", async () => {
    const out = await run((a) => Effect.gen(function* () {
      const early = yield* Effect.flip(a.signInWithPassword("p@example.com", "correct horse"))
      const token = yield* a.createSignInToken("P@example.com", "correct horse")
      // Nothing works until the link is used: that's what proves the email is theirs.
      const before = yield* Effect.flip(a.signInWithPassword("p@example.com", "correct horse"))
      const viaLink = yield* a.signIn(token, "correct horse")
      const wrong = yield* Effect.flip(a.signInWithPassword("p@example.com", "wrong horse"))
      const right = yield* a.signInWithPassword("p@example.com", "correct horse")
      return { early: early._tag, before: before._tag, wrong: wrong._tag, same: right.user.userId === viaLink.user.userId, email: right.user.email }
    }))
    expect(out).toEqual({ early: "InvalidCredentials", before: "InvalidCredentials", wrong: "InvalidCredentials", same: true, email: "p@example.com" })
  })

  it("a password link only works with that password, so nobody can set one for someone else", async () => {
    const out = await run((a) => Effect.gen(function* () {
      yield* a.signIn(yield* a.createSignInToken("v@example.com", "victim password"), "victim password")
      const pending = yield* a.createSignInToken("v@example.com", "attacker password")
      const attacker = yield* Effect.flip(a.signInWithPassword("v@example.com", "attacker password"))
      // The owner opens the email someone else asked for: without the attacker's password it does nothing.
      const clicked = yield* Effect.flip(a.signIn(pending))
      const guessed = yield* Effect.flip(a.signIn(pending, "victim password"))
      const victim = yield* a.signInWithPassword("v@example.com", "victim password")
      const still = yield* Effect.flip(a.signInWithPassword("v@example.com", "attacker password"))
      return { attacker: attacker._tag, clicked: clicked._tag, guessed: guessed._tag, victim: victim.user.email, still: still._tag }
    }))
    expect(out).toEqual({ attacker: "InvalidCredentials", clicked: "PasswordNeeded", guessed: "PasswordNeeded", victim: "v@example.com", still: "InvalidCredentials" })
  })

  it("a reset ends every other session", async () => {
    const out = await run((a) => Effect.gen(function* () {
      const first = yield* a.signIn(yield* a.createSignInToken("r@example.com", "old password"), "old password")
      const other = yield* a.signInWithPassword("r@example.com", "old password")
      const reset = yield* a.signIn(yield* a.createSignInToken("r@example.com", "new password"), "new password")
      return {
        first: Option.isSome(yield* a.session(first.session)),
        other: Option.isSome(yield* a.session(other.session)),
        reset: Option.isSome(yield* a.session(reset.session)),
        old: (yield* Effect.flip(a.signInWithPassword("r@example.com", "old password")))._tag
      }
    }))
    expect(out).toEqual({ first: false, other: false, reset: true, old: "InvalidCredentials" })
  })

  it("counts guesses sent all at once", async () => {
    const out = await run((a) => Effect.gen(function* () {
      yield* a.signIn(yield* a.createSignInToken("c@example.com", "the real one"), "the real one")
      const results = yield* Effect.forEach(
        Array.from({ length: 30 }, (_, i) => i),
        (i) => Effect.flip(a.signInWithPassword("c@example.com", `guess ${i}`)),
        { concurrency: "unbounded" }
      )
      return results.filter((e) => e._tag === "InvalidCredentials").length
    }))
    expect(out).toBe(RATE_LIMITS.passwordFailures)
  })

  it("stops guessing after too many failures", async () => {
    const out = await run((a) => Effect.gen(function* () {
      yield* a.signIn(yield* a.createSignInToken("g@example.com", "the real one"), "the real one")
      for (let i = 0; i < RATE_LIMITS.passwordFailures; i++) yield* Effect.flip(a.signInWithPassword("g@example.com", `guess ${i}`))
      return (yield* Effect.flip(a.signInWithPassword("g@example.com", "the real one")))._tag
    }))
    expect(out).toBe("RateLimited")
  })
})

describe("settings", () => {
  it("switching AI off stops assistant tokens working, and back on restores them", async () => {
    const out = await run((a) => Effect.gen(function* () {
      const { user } = yield* a.signIn(yield* a.createSignInToken("s@example.com"))
      const defaults = yield* a.settings(user)
      const { token } = yield* a.createAccessToken(user, "Claude")
      const on = yield* a.accessTokenUser(token)
      yield* a.updateSettings(user, { ai: false })
      const off = yield* a.accessTokenUser(token)
      yield* a.updateSettings(user, { ai: true })
      const back = yield* a.accessTokenUser(token)
      return { defaults, on: Option.isSome(on), off: Option.isSome(off), back: Option.isSome(back) }
    }))
    expect(out).toEqual({ defaults: { ai: true }, on: true, off: false, back: true })
  })
})

describe("invites", () => {
  it("lapse after two weeks, are used up by signing up, and can be renewed or revoked", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const out = await run((a) => Effect.gen(function* () {
      const { user: boss } = yield* a.signIn(yield* a.createSignInToken("boss@example.com"))
      const invite = yield* a.createInvite(boss, "Guest@Example.com")
      const open = yield* a.hasOpenInvite("guest@example.com")
      vi.setSystemTime(Date.now() + 15 * 24 * 60 * 60_000)
      const lapsed = yield* a.hasOpenInvite("guest@example.com")
      const renewed = yield* a.createInvite(boss, "guest@example.com")
      const sameInvite = renewed.inviteId === invite.inviteId
      const reopened = yield* a.hasOpenInvite("guest@example.com")
      yield* a.signIn(yield* a.createSignInToken("guest@example.com"))
      const listed = yield* a.listInvites
      const afterJoin = yield* a.hasOpenInvite("guest@example.com")
      const exists = yield* a.userExists("GUEST@example.com")
      const member = yield* Effect.flip(a.createInvite(boss, "guest@example.com"))
      const other = yield* a.createInvite(boss, "other@example.com")
      yield* a.revokeInvite(other.inviteId)
      return { open, lapsed, sameInvite, reopened, used: listed.map((i) => i.usedAt !== undefined), afterJoin, exists, member: member._tag, revoked: yield* a.hasOpenInvite("other@example.com") }
    }))
    expect(out).toEqual({ open: true, lapsed: false, sameInvite: true, reopened: true, used: [true], afterJoin: false, exists: true, member: "AlreadyMember", revoked: false })
  })
})
