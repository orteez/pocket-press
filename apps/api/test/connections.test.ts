import { DEFAULT_SETTINGS, type User } from "@pocketpress/schema"
import { Effect, Option } from "effect"
import { createHash } from "node:crypto"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Accounts } from "../src/Accounts.ts"
import { ACCESS_SECONDS, CODE_SECONDS, type Consent, hashSecret, MAX_CONNECTIONS, REFRESH_DAYS } from "../src/Connections.ts"
import { accountsLayer, usingPostgres } from "./layers.ts"

afterEach(() => void vi.useRealTimers())

type Shape = typeof Accounts.Service
const run = <A, E>(f: (a: Shape) => Effect.Effect<A, E>) =>
  Effect.runPromise(Effect.flatMap(Effect.gen(function* () { return yield* Accounts }), f).pipe(Effect.provide(accountsLayer)))

const APP = "https://assistant.test/client.json"
const RESOURCE = "https://pp.test/mcp"
const verifier = "v".repeat(43)
const consent: Consent = {
  clientId: APP, clientName: "Helper", redirectUri: "https://assistant.test/back", challenge: createHash("sha256").update(verifier).digest("base64url"),
  scopes: ["read", "suggest"], resource: RESOURCE, refresh: true
}
const join = (a: Shape, email = "amy@example.com") => Effect.map(a.signInVerified(email), (s) => s.user)
const connect = (a: Shape, user: User, over: Partial<Consent> = {}) =>
  Effect.gen(function* () {
    const code = yield* a.connections.createCode(user, { ...consent, ...over })
    return { code, tokens: Option.getOrThrow(yield* a.connections.exchange({ code, clientId: APP, verifier, redirectUri: consent.redirectUri })) }
  })
const works = (a: Shape, token: string, resource = RESOURCE) => Effect.map(a.connections.tokenUser(token, resource), Option.isSome)

describe(usingPostgres ? "connected assistants on Postgres" : "connected assistants in memory", () => {
  it("turns a code into tokens that act for the writer, and lists the connection without secrets", async () => {
    const out = await run((a) => Effect.gen(function* () {
      const amy = yield* join(a)
      const { tokens } = yield* connect(a, amy)
      const before = yield* a.connections.list(amy)
      const used = Option.getOrThrow(yield* a.connections.tokenUser(tokens.accessToken, RESOURCE))
      return { amy, tokens, before, used, after: yield* a.connections.list(amy) }
    }))
    expect(out.used).toEqual({ user: out.amy, scopes: ["read", "suggest"] })
    expect(out.tokens.accessToken).toMatch(/^ppoa_[\w-]{43}$/)
    expect(out.tokens.refreshToken).toMatch(/^ppor_[\w-]{86}$/)
    expect(out.before).toEqual([{ connectionId: expect.stringMatching(/^con_/), name: "Helper", clientId: APP, scopes: ["read", "suggest"], createdAt: expect.any(String) }])
    expect(out.after[0]!.lastUsedAt).toEqual(expect.any(String))
  })

  it("a code works once; using it again correctly ends the connection it made", async () => {
    const out = await run((a) => Effect.gen(function* () {
      const amy = yield* join(a)
      const { code, tokens } = yield* connect(a, amy)
      // Someone holding the code but not the verifier can't end it.
      const thief = yield* a.connections.exchange({ code, clientId: APP, verifier: "x".repeat(43) })
      const still = yield* works(a, tokens.accessToken)
      const again = yield* a.connections.exchange({ code, clientId: APP, verifier })
      return [Option.isNone(thief), still, Option.isNone(again), yield* works(a, tokens.accessToken), (yield* a.connections.list(amy)).length]
    }))
    expect(out).toEqual([true, true, true, false, 0])
  })

  it("two exchanges of one code at the same moment never both succeed", async () => {
    const wins = await run((a) => Effect.gen(function* () {
      const code = yield* a.connections.createCode(yield* join(a), consent)
      const all = yield* Effect.all(Array.from({ length: 4 }, () => a.connections.exchange({ code, clientId: APP, verifier })), { concurrency: 4 })
      return all.filter(Option.isSome).length
    }))
    expect(wins).toBe(1)
  })

  it("refuses a code with another app, another return address, a wrong verifier, or after a minute, and wrong tries don't burn it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const out = await run((a) => Effect.gen(function* () {
      const amy = yield* join(a)
      const code = yield* a.connections.createCode(amy, consent)
      const tries = []
      for (const use of [
        { clientId: "https://evil.test/client.json", verifier }, { clientId: APP, verifier, redirectUri: "https://assistant.test/back/" },
        { clientId: APP, verifier: "w".repeat(43) }, { clientId: APP, verifier: "" }, { clientId: APP, verifier: consent.challenge }
      ]) tries.push(Option.isNone(yield* a.connections.exchange({ code, ...use })))
      tries.push(Option.isSome(yield* a.connections.exchange({ code, clientId: APP, verifier })))
      const late = yield* a.connections.createCode(amy, consent)
      vi.setSystemTime(Date.now() + CODE_SECONDS * 1000)
      tries.push(Option.isNone(yield* a.connections.exchange({ code: late, clientId: APP, verifier })))
      return tries
    }))
    expect(out).toEqual([true, true, true, true, true, true, true])
  })

  it("replaces both tokens on refresh, and an old refresh token ends the connection", async () => {
    const out = await run((a) => Effect.gen(function* () {
      const amy = yield* join(a)
      const { tokens: first } = yield* connect(a, amy)
      const second = Option.getOrThrow(yield* a.connections.refresh(first.refreshToken!, APP))
      const fresh = [yield* works(a, first.accessToken), yield* works(a, second.accessToken), first.refreshToken === second.refreshToken]
      const reused = yield* a.connections.refresh(first.refreshToken!, APP)
      return { fresh, reused: Option.isNone(reused), after: [yield* works(a, second.accessToken), Option.isSome(yield* a.connections.refresh(second.refreshToken!, APP)), (yield* a.connections.list(amy)).length] }
    }))
    expect(out).toEqual({ fresh: [false, true, false], reused: true, after: [false, false, 0] })
  })

  it("a refresh token is no use to another app, and trying doesn't disturb the right one", async () => {
    const out = await run((a) => Effect.gen(function* () {
      const { tokens } = yield* connect(a, yield* join(a))
      const other = yield* a.connections.refresh(tokens.refreshToken!, "https://evil.test/client.json")
      const junk = yield* Effect.all(["", "ppor_", "ppor_x", tokens.accessToken, `ppor_${"a".repeat(86)}`].map((t) => a.connections.refresh(t, APP)))
      return [Option.isNone(other), junk.every(Option.isNone), Option.isSome(yield* a.connections.refresh(tokens.refreshToken!, APP))]
    }))
    expect(out).toEqual([true, true, true])
  })

  it("a refresh can ask for less, never for more than the writer allowed", async () => {
    const out = await run((a) => Effect.gen(function* () {
      const amy = yield* join(a)
      const full = Option.getOrThrow(yield* a.connections.refresh((yield* connect(a, amy)).tokens.refreshToken!, APP, ["read"]))
      const back = Option.getOrThrow(yield* a.connections.refresh(full.refreshToken!, APP))
      const small = Option.getOrThrow(yield* a.connections.refresh((yield* connect(a, amy, { scopes: ["read"] })).tokens.refreshToken!, APP, ["read", "suggest"]))
      return [full.scopes, Option.getOrThrow(yield* a.connections.tokenUser(back.accessToken, RESOURCE)).scopes, small.scopes, Option.getOrThrow(yield* a.connections.tokenUser(small.accessToken, RESOURCE)).scopes]
    }))
    expect(out).toEqual([["read"], ["read", "suggest"], ["read"], ["read"]])
  })

  it("access tokens last an hour, are only for their own address, and unused connections end after 30 days", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const out = await run((a) => Effect.gen(function* () {
      const amy = yield* join(a)
      const { tokens } = yield* connect(a, amy)
      const { tokens: brief } = yield* connect(a, amy, { refresh: false })
      const start = Date.now()
      const elsewhere = yield* works(a, tokens.accessToken, "https://other.test/mcp")
      vi.setSystemTime(start + ACCESS_SECONDS * 1000 - 1)
      const before = yield* works(a, tokens.accessToken)
      vi.setSystemTime(start + ACCESS_SECONDS * 1000 + 1000)
      const after = yield* works(a, tokens.accessToken)
      const listed = (yield* a.connections.list(amy)).length // the one with no refresh token has nothing left
      vi.setSystemTime(start + REFRESH_DAYS * 86_400_000 + 1000)
      return { brief: brief.refreshToken, elsewhere, before, after, listed, refreshed: Option.isSome(yield* a.connections.refresh(tokens.refreshToken!, APP)), left: (yield* a.connections.list(amy)).length }
    }))
    expect(out).toEqual({ brief: undefined, elsewhere: false, before: true, after: false, listed: 1, refreshed: false, left: 0 })
  })

  it("rests while AI is off and works again when it's back on", async () => {
    const out = await run((a) => Effect.gen(function* () {
      const amy = yield* join(a)
      const { tokens } = yield* connect(a, amy)
      yield* a.updateSettings(amy, { ...DEFAULT_SETTINGS, ai: false })
      const off = yield* works(a, tokens.accessToken)
      yield* a.updateSettings(amy, DEFAULT_SETTINGS)
      return [off, yield* works(a, tokens.accessToken)]
    }))
    expect(out).toEqual([false, true])
  })

  it("one writer can't see or end another's connection, and ending one stops both of its tokens", async () => {
    const out = await run((a) => Effect.gen(function* () {
      const amy = yield* join(a), bo = yield* join(a, "bo@example.com")
      const { tokens } = yield* connect(a, amy)
      const [mine] = yield* a.connections.list(amy)
      yield* a.connections.revoke(bo, mine!.connectionId)
      const kept = [(yield* a.connections.list(bo)).length, yield* works(a, tokens.accessToken)]
      yield* a.connections.revoke(amy, mine!.connectionId)
      return [...kept, yield* works(a, tokens.accessToken), Option.isSome(yield* a.connections.refresh(tokens.refreshToken!, APP))]
    }))
    expect(out).toEqual([0, true, false, false])
  })

  it("deleting the account ends its connections and unused codes", async () => {
    const out = await run((a) => Effect.gen(function* () {
      const amy = yield* join(a)
      const { tokens } = yield* connect(a, amy)
      const code = yield* a.connections.createCode(amy, consent)
      yield* a.deleteAccount(amy)
      const again = yield* join(a)
      return [yield* works(a, tokens.accessToken), Option.isSome(yield* a.connections.refresh(tokens.refreshToken!, APP)), Option.isSome(yield* a.connections.exchange({ code, clientId: APP, verifier })), (yield* a.connections.list(again)).length]
    }))
    expect(out).toEqual([false, false, false, 0])
  })

  it("an account holds a bounded number of connections, even when asked all at once", async () => {
    const out = await run((a) => Effect.gen(function* () {
      const amy = yield* join(a)
      const codes = yield* Effect.all(Array.from({ length: MAX_CONNECTIONS + 5 }, () => a.connections.createCode(amy, consent)))
      const made = yield* Effect.all(codes.map((code) => a.connections.exchange({ code, clientId: APP, verifier })), { concurrency: 8 })
      return [made.filter(Option.isSome).length, (yield* a.connections.list(amy)).length]
    }))
    expect(out).toEqual([MAX_CONNECTIONS, MAX_CONNECTIONS])
  })
})

it.skipIf(!usingPostgres)("the database holds only hashes of codes and tokens", async () => {
  const { Db, layerFromUrl } = await import("../src/Db.ts")
  const { code, tokens } = await run((a) => Effect.flatMap(join(a), (u) => connect(a, u)))
  const rows = await Effect.runPromise(Effect.gen(function* () {
    const db = yield* Db
    return JSON.stringify([yield* db.query("select * from oauth_codes"), yield* db.query("select * from oauth_connections")])
  }).pipe(Effect.provide(layerFromUrl(process.env.TEST_DATABASE_URL!, { max: 1 }))))
  for (const secret of [code, tokens.accessToken, tokens.refreshToken!]) {
    expect(rows).not.toContain(secret)
    expect(rows).toContain(hashSecret(secret))
  }
})
