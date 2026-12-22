import { ConfigProvider, Effect, Layer, Option } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { createHash, generateKeyPairSync, type KeyObject, randomBytes, sign } from "node:crypto"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Accounts } from "../src/Accounts.ts"
import { BlogAddress } from "../src/blog.ts"
import { ApiRoutes } from "../src/handlers.ts"
import { Mailer, noMail } from "../src/Mailer.ts"
import { PASSKEY_LIMITS } from "../src/passkeys.ts"
import { relyingPartyOf } from "../src/webauthn.ts"
import { accountsLayer, stores, usingPostgres } from "./layers.ts"

const apps: Array<{ dispose: () => Promise<void> }> = []
afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(apps.splice(0).map((a) => a.dispose()))
})

const ORIGIN = "https://write.example.com"
const OWNER = "owner@example.com"
const FAILED = { _tag: "InvalidCredentials", message: "That passkey didn't work. Try again, or sign in another way." }
const REFUSED = { _tag: "PasskeyRefused", message: "That passkey couldn't be added. Try again." }

type Call = (method: string, path: string, opts?: { body?: unknown; cookie?: string; headers?: Record<string, string> }) => Promise<Response>

const makeApp = (env: Record<string, string> = {}, mailer: Layer.Layer<Mailer> = Mailer.layerLog, accounts?: Layer.Layer<Accounts>) => {
  const config = ConfigProvider.layer(ConfigProvider.fromEnv({ env: { SUPER_ADMIN_EMAILS: OWNER, TRUSTED_PROXY_HOPS: "1", ...(env.PUBLIC_URL === "" ? {} : { PUBLIC_URL: ORIGIN }), ...Object.fromEntries(Object.entries(env).filter(([, v]) => v !== "")) } }))
  const all = stores.pipe(Layer.provide(config))
  const app = HttpRouter.toWebHandler(
    ApiRoutes.pipe(Layer.provide([accounts ? Layer.merge(all, accounts) : all, BlogAddress.layer.pipe(Layer.provide(config)), mailer, HttpServer.layerServices, config])),
    { disableLogger: true }
  ) as unknown as { handler: (r: Request) => Promise<Response>; dispose: () => Promise<void> }
  apps.push(app)
  const call: Call = (method, path, opts = {}) =>
    app.handler(new Request(`http://internal.test${path}`, {
      method,
      headers: { ...(opts.body === undefined ? {} : { "content-type": "application/json" }), ...(opts.cookie ? { cookie: opts.cookie } : {}), ...opts.headers },
      ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) })
    }))
  const signIn = async (email: string) => {
    const { devLink } = (await (await call("POST", "/api/auth/link", { body: { email } })).json()) as { devLink: string }
    return cookieOf(await call("POST", "/api/auth/verify", { body: { token: new URL(devLink).searchParams.get("signin") } }))
  }
  return { call, signIn }
}
const cookieOf = (res: Response) => res.headers.get("set-cookie")!.split(";")[0]!
const json = async (res: Response) => (await res.json()) as Record<string, any>

const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url")
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest()
const flip = (text: string, at = -1) => { const b = Buffer.from(text, "base64url"); const i = at < 0 ? b.length + at : at; b[i] = b[i]! ^ 1; return b64(b) }

/** What a test can make the device or browser get wrong. */
interface Wrong {
  type?: string; origin?: string; rpId?: string; flags?: number; count?: number; crossOrigin?: boolean; challenge?: string
  key?: KeyObject; credentialInData?: Buffer
}

/** A security key in software: a real key pair, and the bytes a browser would hand over. */
const makeDevice = (kind: "ES256" | "RS256" = "ES256") => {
  const pair = kind === "ES256" ? generateKeyPairSync("ec", { namedCurve: "P-256" }) : generateKeyPairSync("rsa", { modulusLength: 2048 })
  const id = randomBytes(32)
  let count = 0
  let userHandle = ""
  /** The key as the authenticator writes it (COSE, in CBOR). */
  const cose = () => {
    const jwk = pair.publicKey.export({ format: "jwk" })
    const raw = (s?: string) => Buffer.from(s!, "base64url")
    return kind === "ES256"
      ? Buffer.concat([Buffer.from("a5010203262001215820", "hex"), raw(jwk.x), Buffer.from("225820", "hex"), raw(jwk.y)])
      : Buffer.concat([Buffer.from("a401030339010020590100", "hex"), raw(jwk.n), Buffer.from("2143010001", "hex")])
  }
  const clientData = (type: string, challenge: string, w: Wrong) =>
    b64(JSON.stringify({ type: w.type ?? type, challenge: w.challenge ?? challenge, origin: w.origin ?? ORIGIN, crossOrigin: w.crossOrigin ?? false }))
  const header = (rpId: string, flags: number, w: Wrong) => {
    const tail = Buffer.alloc(5)
    tail[0] = w.flags ?? flags
    tail.writeUInt32BE(w.count ?? count, 1)
    return Buffer.concat([sha(w.rpId ?? rpId), tail])
  }
  return {
    id: b64(id),
    get userHandle() { return userHandle },
    create: (o: { challenge: string; rpId: string; userId: string }, w: Wrong = {}) => {
      userHandle = b64(o.userId)
      const inData = w.credentialInData ?? id
      const length = Buffer.alloc(2)
      length.writeUInt16BE(inData.length)
      return {
        name: "My phone", id: b64(id), clientDataJSON: clientData("webauthn.create", o.challenge, w),
        authenticatorData: b64(Buffer.concat([header(o.rpId, 0x45, w), Buffer.alloc(16), length, inData, cose()])),
        publicKey: b64((w.key ?? pair.publicKey).export({ format: "der", type: "spki" }))
      }
    },
    get: (o: { challenge: string; rpId: string }, w: Wrong = {}) => {
      count++
      const clientDataJSON = clientData("webauthn.get", o.challenge, w)
      const auth = header(o.rpId, 0x05, w)
      const signature = sign("sha256", Buffer.concat([auth, sha(Buffer.from(clientDataJSON, "base64url"))]), w.key ?? pair.privateKey)
      return { id: b64(id), clientDataJSON, authenticatorData: b64(auth), signature: b64(signature), userHandle }
    }
  }
}
type Device = ReturnType<typeof makeDevice>

const addOptions = async (call: Call, cookie: string) => (await json(await call("POST", "/api/passkeys/options", { cookie }))) as { challenge: string; rpId: string; userId: string; exclude: Array<string> }
const signInOptions = async (call: Call) => (await json(await call("POST", "/api/auth/passkey/options"))) as { challenge: string; rpId: string }
const add = async (call: Call, cookie: string, device: Device, wrong?: Wrong) =>
  call("POST", "/api/passkeys", { cookie, body: device.create(await addOptions(call, cookie), wrong) })
const passkeySignIn = async (call: Call, device: Device, wrong?: Wrong) =>
  call("POST", "/api/auth/passkey", { body: device.get(await signInOptions(call), wrong) })

/** Amy, signed in, with one passkey. */
const setUp = async (env?: Record<string, string>, kind?: "ES256" | "RS256") => {
  const app = makeApp(env)
  const amy = await app.signIn("amy@example.com")
  const device = makeDevice(kind)
  const added = await add(app.call, amy, device)
  expect(added.status).toBe(200)
  return { ...app, amy, device, added: await json(added) }
}

describe("passkeys", () => {
  for (const kind of ["ES256", "RS256"] as const) {
    it(`a writer adds one, signs in with it on a fresh browser, and removes it (${kind})`, async () => {
      const { call, amy, device, added } = await setUp({}, kind)
      expect(added).toEqual({ passkeyId: expect.stringMatching(/^pk_/), name: "My phone", createdAt: expect.any(String) })

      const res = await passkeySignIn(call, device)
      expect(res.status).toBe(200)
      expect(res.headers.get("set-cookie")).toMatch(/^pp_session=.+HttpOnly.*Secure/)
      expect(await json(res)).toMatchObject({ email: "amy@example.com" })
      expect(await json(await call("GET", "/api/auth/me", { cookie: cookieOf(res) }))).toMatchObject({ email: "amy@example.com" })

      // The list never shows keys or credential ids.
      const listed = await json(await call("GET", "/api/passkeys", { cookie: amy }))
      expect(listed).toEqual([{ ...added, lastUsedAt: expect.any(String) }])

      expect((await call("DELETE", `/api/passkeys/${added.passkeyId}`, { cookie: amy })).status).toBe(204)
      expect(await json(await call("GET", "/api/passkeys", { cookie: amy }))).toEqual([])
      const gone = await passkeySignIn(call, device)
      expect(gone.status).toBe(401)
      expect(await json(gone)).toEqual(FAILED)
      expect(gone.headers.get("set-cookie")).toBeNull()
    })
  }

  it("managing them needs a session, and one writer can't touch another's", async () => {
    const { call, signIn, amy, added, device } = await setUp()
    for (const [method, path] of [["GET", "/api/passkeys"], ["POST", "/api/passkeys/options"], ["DELETE", `/api/passkeys/${added.passkeyId}`]] as const) {
      expect((await call(method, path)).status, `${method} ${path}`).toBe(401)
    }
    const bo = await signIn("bo@example.com")
    expect(await json(await call("GET", "/api/passkeys", { cookie: bo }))).toEqual([])
    expect((await call("DELETE", `/api/passkeys/${added.passkeyId}`, { cookie: bo })).status).toBe(204)
    expect(await json(await call("GET", "/api/passkeys", { cookie: amy }))).toHaveLength(1)
    // Nor claim a passkey that is already Amy's.
    const stolen = await add(call, bo, device)
    expect([stolen.status, await json(stolen)]).toEqual([409, { _tag: "PasskeyRefused", message: "That passkey is already in use here." }])
  })

  it("tells the browser which passkeys the account has, and stops at 20", async () => {
    const { call, amy, device } = await setUp()
    expect(await addOptions(call, amy)).toEqual({ challenge: expect.stringMatching(/^[\w-]{43}$/), rpId: "write.example.com", userId: expect.stringMatching(/^u_/), exclude: [device.id] })
    for (let i = 1; i < 20; i++) expect((await add(call, amy, makeDevice())).status).toBe(200)
    const over = await add(call, amy, makeDevice())
    expect([over.status, (await json(over)).message]).toEqual([409, "You can have up to 20 passkeys. Remove one first."])
  })
})

describe("a passkey sign-in is refused", () => {
  const cases: ReadonlyArray<[string, Wrong]> = [
    ["from another origin", { origin: "https://evil.example.com" }],
    ["from the same host on another port", { origin: `${ORIGIN}:8443` }],
    ["made for another site (RP ID)", { rpId: "example.com" }],
    ["when nobody was present, even if it says verified", { flags: 0x04 }],
    ["when it is an answer to adding a passkey", { type: "webauthn.create" }],
    ["inside another site's page", { crossOrigin: true }],
    ["with a challenge the server never made", { challenge: b64(randomBytes(32)) }],
    ["signed by another key", { key: generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey }]
  ]
  for (const [name, wrong] of cases) {
    it(name, async () => {
      const { call, device } = await setUp()
      const res = await passkeySignIn(call, device, wrong)
      expect([res.status, await json(res), res.headers.get("set-cookie")]).toEqual([401, FAILED, null])
      // Only that one thing was wrong: the same device gets in when it's right.
      expect((await passkeySignIn(call, device)).status).toBe(200)
    })
  }

  it("without user verification it still works: that is preferred, not required", async () => {
    const { call, device } = await setUp()
    expect((await passkeySignIn(call, device, { flags: 0x01 })).status).toBe(200)
  })

  it("when any signed part was changed on the way", async () => {
    const { call, device } = await setUp()
    for (const change of [
      (a: ReturnType<Device["get"]>) => ({ ...a, signature: flip(a.signature) }),
      (a: ReturnType<Device["get"]>) => ({ ...a, authenticatorData: flip(a.authenticatorData) }),
      (a: ReturnType<Device["get"]>) => ({ ...a, clientDataJSON: b64(Buffer.concat([Buffer.from(a.clientDataJSON, "base64url"), Buffer.from(" ")])) }),
      (a: ReturnType<Device["get"]>) => ({ ...a, userHandle: b64("u_someone_else") }),
      (a: ReturnType<Device["get"]>) => ({ ...a, userHandle: "" })
    ]) {
      const res = await call("POST", "/api/auth/passkey", { body: change(device.get(await signInOptions(call))) })
      expect([res.status, await json(res)]).toEqual([401, FAILED])
    }
  })

  it("the second time the same answer is sent, and after a failed try with that challenge", async () => {
    const { call, device } = await setUp()
    const body = device.get(await signInOptions(call))
    expect((await call("POST", "/api/auth/passkey", { body })).status).toBe(200)
    expect((await call("POST", "/api/auth/passkey", { body })).status).toBe(401)
    const options = await signInOptions(call)
    expect((await call("POST", "/api/auth/passkey", { body: device.get(options, { rpId: "example.com" }) })).status).toBe(401)
    expect((await call("POST", "/api/auth/passkey", { body: device.get(options) })).status).toBe(401)
  })

  it("when the challenge is over five minutes old", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const { call, device } = await setUp()
    const inTime = device.get(await signInOptions(call)), late = device.get(await signInOptions(call))
    vi.setSystemTime(Date.now() + 5 * 60_000 - 1000)
    expect((await call("POST", "/api/auth/passkey", { body: inTime })).status).toBe(200)
    vi.setSystemTime(Date.now() + 1000)
    expect((await call("POST", "/api/auth/passkey", { body: late })).status).toBe(401)
  })

  it("when it answers a challenge made for adding a passkey", async () => {
    const { call, amy, device } = await setUp()
    expect((await call("POST", "/api/auth/passkey", { body: device.get(await addOptions(call, amy)) })).status).toBe(401)
  })

  it("when its counter doesn't go up (a copied key), unless the device doesn't count", async () => {
    const { call, device } = await setUp()
    expect((await passkeySignIn(call, device, { count: 7 })).status).toBe(200)
    expect((await passkeySignIn(call, device, { count: 7 })).status).toBe(401)
    expect((await passkeySignIn(call, device, { count: 0 })).status).toBe(401)
    expect((await passkeySignIn(call, device, { count: 8 })).status).toBe(200)
    const synced = await setUp()
    for (let i = 0; i < 2; i++) expect((await passkeySignIn(synced.call, synced.device, { count: 0 })).status).toBe(200)
  })

  it("the same way for an unknown passkey and for junk, never with a 500", async () => {
    const { call } = await setUp()
    const stranger = await passkeySignIn(call, makeDevice())
    expect([stranger.status, await json(stranger)]).toEqual([401, FAILED])
    const empty = { id: "", clientDataJSON: "", authenticatorData: "", signature: "", userHandle: "" }
    for (const junk of [{}, { clientDataJSON: b64("null") }, { clientDataJSON: b64("[1]") }, { clientDataJSON: "%%%", id: "%%%" }, { authenticatorData: "AAAA" }]) {
      const res = await call("POST", "/api/auth/passkey", { body: { ...empty, ...junk } })
      expect([res.status, await json(res)]).toEqual([401, FAILED])
    }
    expect((await call("POST", "/api/auth/passkey", { body: { ...empty, id: 1 } })).status).toBe(400)
    expect((await call("POST", "/api/auth/passkey", { body: { ...empty, signature: "A".repeat(5000) } })).status).toBe(400)
  })
})

describe("adding a passkey is refused", () => {
  const cases: ReadonlyArray<[string, Wrong]> = [
    ["from another origin", { origin: "https://evil.example.com" }],
    ["for another site (RP ID)", { rpId: "example.com" }],
    ["when nobody was present", { flags: 0x44 }],
    ["when it is an answer to signing in", { type: "webauthn.get" }],
    ["inside another site's page", { crossOrigin: true }],
    ["with a challenge the server never made", { challenge: b64(randomBytes(32)) }],
    ["when there is no credential in it", { flags: 0x05 }],
    ["when the id isn't the one the device made", { credentialInData: randomBytes(32) }],
    ["when the key isn't the one the device made", { key: generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey }],
    ["with a kind of key we didn't ask for", { key: generateKeyPairSync("ed25519").publicKey }],
    ["with another curve", { key: generateKeyPairSync("ec", { namedCurve: "P-384" }).publicKey }],
    ["with a short RSA key", { key: generateKeyPairSync("rsa", { modulusLength: 1024 }).publicKey }]
  ]
  it.each(cases)("%s", async (_name, wrong) => {
    const { call, signIn } = makeApp()
    const amy = await signIn("amy@example.com")
    const device = makeDevice()
    const res = await add(call, amy, device, wrong)
    expect([res.status, await json(res)]).toEqual([409, REFUSED])
    expect(await json(await call("GET", "/api/passkeys", { cookie: amy }))).toEqual([])
    expect((await add(call, amy, device)).status).toBe(200)
  })

  it("with someone else's challenge, a sign-in challenge, or one already used", async () => {
    const { call, signIn, amy } = await setUp()
    const bo = await signIn("bo@example.com")
    const { userId } = await addOptions(call, bo)
    const used = await addOptions(call, bo)
    expect((await call("POST", "/api/passkeys", { cookie: bo, body: makeDevice().create(used) })).status).toBe(200)
    for (const options of [await addOptions(call, amy), { ...(await signInOptions(call)), userId }, used]) {
      const res = await call("POST", "/api/passkeys", { cookie: bo, body: makeDevice().create(options) })
      expect([res.status, await json(res)]).toEqual([409, REFUSED])
    }
  })

  it("when it is junk, never with a 500", async () => {
    const { call, amy } = await setUp()
    const body = { name: "x", id: "", clientDataJSON: "", authenticatorData: "", publicKey: "" }
    expect((await call("POST", "/api/passkeys", { cookie: amy, body })).status).toBe(409)
    const good = makeDevice().create(await addOptions(call, amy))
    expect((await call("POST", "/api/passkeys", { cookie: amy, body: { ...good, publicKey: b64("not a key") } })).status).toBe(409)
    expect((await call("POST", "/api/passkeys", { cookie: amy, body: { ...body, name: "" } })).status).toBe(400)
  })
})

describe("passkeys and the rest of the account", () => {
  it("someone taken off SIGN_IN_ALLOWLIST can't use an old passkey", async () => {
    // One set of accounts, two server settings: the passkey was added before the list changed.
    const shared = Layer.succeed(Accounts, await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      const memo = yield* Layer.build(Accounts.layerMemory)
      return Effect.runSync(Effect.provide(Effect.gen(function* () { return yield* Accounts }), memo))
    }))))
    const before = makeApp({}, Mailer.layerLog, shared)
    const device = makeDevice()
    expect((await add(before.call, await before.signIn("amy@example.com"), device)).status).toBe(200)
    const off = await passkeySignIn(makeApp({ SIGN_IN_ALLOWLIST: "@team.org" }, Mailer.layerLog, shared).call, device)
    expect([off.status, await json(off)]).toEqual([401, FAILED])
    // Closed sign-ups never lock out someone who has an account.
    expect((await passkeySignIn(makeApp({ SIGN_IN_ALLOWLIST: "amy@example.com", SIGNUPS: "closed" }, Mailer.layerLog, shared).call, device)).status).toBe(200)
  })

  it("adding one is announced to the account's address; a refused one isn't", async () => {
    const links: Array<string> = []
    const notices: Array<[string, string, string]> = []
    const mailer = Layer.succeed(Mailer, Mailer.of({
      ...noMail, kind: "email",
      sendSignInLink: (_, url) => Effect.sync(() => void links.push(url)),
      sendNotice: (...notice) => Effect.sync(() => void notices.push(notice))
    }))
    const { call } = makeApp({}, mailer)
    await call("POST", "/api/auth/link", { body: { email: "amy@example.com" } })
    await vi.waitFor(() => expect(links).toHaveLength(1))
    const amy = cookieOf(await call("POST", "/api/auth/verify", { body: { token: new URL(links[0]!).searchParams.get("signin") } }))
    const device = makeDevice()
    expect((await add(call, amy, device, { origin: "https://evil.example.com" })).status).toBe(409)
    expect((await add(call, amy, device)).status).toBe(200)
    await vi.waitFor(() => expect(notices).toEqual([["amy@example.com", "passkey_added", `${ORIGIN}/`]]))
  })

  it("setting a password removes the passkeys, so one added by an intruder stops working", async () => {
    const { call, device } = await setUp()
    const password = "a brand new password"
    const { devLink } = await json(await call("POST", "/api/auth/register", { body: { email: "amy@example.com", password } }))
    // Asking for the link changes nothing: a stranger can ask.
    expect((await passkeySignIn(call, device)).status).toBe(200)
    const reset = await call("POST", "/api/auth/verify", { body: { token: new URL(devLink).searchParams.get("signin"), password } })
    expect(reset.status).toBe(200)
    expect(await json(await call("GET", "/api/passkeys", { cookie: cookieOf(reset) }))).toEqual([])
    const gone = await passkeySignIn(call, device)
    expect([gone.status, await json(gone)]).toEqual([401, FAILED])
  })

  it("god mode can look at the list but not add or remove", async () => {
    const { call, signIn, amy, added } = await setUp()
    const owner = await signIn(OWNER)
    const ghost = cookieOf(await call("POST", "/api/admin/ghost", { cookie: owner, body: { email: "amy@example.com" } }))
    expect(await json(await call("GET", "/api/passkeys", { cookie: ghost }))).toEqual([added])
    const body = makeDevice().create(await addOptions(call, amy))
    for (const [method, path, opts] of [
      ["POST", "/api/passkeys/options", {}], ["POST", "/api/passkeys", { body }], ["DELETE", `/api/passkeys/${added.passkeyId}`, {}]
    ] as const) {
      const res = await call(method, path, { cookie: ghost, ...opts })
      expect([res.status, (await json(res))._tag], `${method} ${path}`).toEqual([403, "GhostReadOnly"])
    }
    expect(await json(await call("GET", "/api/passkeys", { cookie: amy }))).toHaveLength(1)
  })

  it("the download lists their names only; deleting the account erases them", async () => {
    const { call, signIn, amy, device } = await setUp()
    const text = await (await call("GET", "/api/account/export", { cookie: amy })).text()
    expect(JSON.parse(text).passkeys).toEqual(["My phone"])
    expect(text).not.toContain(device.id)
    expect((await call("POST", "/api/account/delete", { cookie: amy, body: { confirm: "amy@example.com" } })).status).toBe(204)
    expect((await passkeySignIn(call, device)).status).toBe(401)
    // The same email starts again with none, and the old passkey is nobody's.
    const again = await signIn("amy@example.com")
    expect(await json(await call("GET", "/api/passkeys", { cookie: again }))).toEqual([])
    expect((await add(call, again, device)).status).toBe(200)
  })

  it("two sign-ins at once with one counter value: only one gets in", async () => {
    const out = await Effect.runPromise(Effect.gen(function* () {
      const a = yield* Accounts
      const { user } = yield* a.signInVerified("amy@example.com")
      yield* a.addPasskey(user, { name: "Key", credentialId: "c1", publicKey: "k", signCount: 1 })
      const both = yield* Effect.all([a.signInWithPasskey("c1", 2), a.signInWithPasskey("c1", 2)], { concurrency: 2 })
      return [both.filter(Option.isSome).length, Option.isSome(yield* a.signInWithPasskey("nope", 0))]
    }).pipe(Effect.provide(accountsLayer)))
    expect(out).toEqual([1, false])
  })
})

describe("which site passkeys are for", () => {
  it("is PUBLIC_URL, whatever Host the request claims", async () => {
    const { call } = makeApp()
    const res = await call("POST", "/api/auth/passkey/options", { headers: { host: "evil.example.com", "x-forwarded-host": "evil.example.com" } })
    expect((await json(res)).rpId).toBe("write.example.com")
    expect(await json(await call("GET", "/api/status"))).toMatchObject({ passkeys: true })
  })

  it("without PUBLIC_URL there are none on a server with real email, or with a database", async () => {
    const mailer = Layer.succeed(Mailer, Mailer.of({ ...noMail, kind: "email", sendSignInLink: () => Effect.void }))
    // A server with email refuses to start at all without PUBLIC_URL.
    await expect(makeApp({ PUBLIC_URL: "" }, mailer).call("GET", "/api/status")).rejects.toThrow("PUBLIC_URL must be set")
    const headers = { "x-forwarded-host": "write.example.com", "x-forwarded-proto": "https" }
    const { call } = makeApp({ PUBLIC_URL: "" })
    expect((await json(await call("GET", "/api/status", { headers }))).passkeys).toBe(!usingPostgres)
    expect((await call("POST", "/api/auth/passkey/options", { headers })).status).toBe(usingPostgres ? 409 : 200)
    // Test mode at an address browsers don't allow passkeys for.
    expect((await json(await call("GET", "/api/status"))).passkeys).toBe(false)
  })

  it("needs https (or localhost) and a name, not an IP address", () => {
    expect(relyingPartyOf("https://Write.Example.com:8443/app/")).toEqual({ origin: "https://write.example.com:8443", rpId: "write.example.com" })
    expect(relyingPartyOf("http://localhost:5173")).toEqual({ origin: "http://localhost:5173", rpId: "localhost" })
    for (const no of ["http://write.example.com", "http://192.168.1.5:5173", "https://10.0.0.1", "https://[::1]", "not a url"]) expect(relyingPartyOf(no), no).toBeUndefined()
  })
})

describe("a stranger flooding passkey sign-in", () => {
  const from = (ip: string) => ({ "x-forwarded-for": ip })
  it("runs out of challenges for their own address only", async () => {
    const { call } = await setUp()
    const statuses: Array<number> = []
    for (let i = 0; i < PASSKEY_LIMITS.starts + 5; i++) statuses.push((await call("POST", "/api/auth/passkey/options", { headers: from("6.6.6.6") })).status)
    expect(statuses.filter((s) => s === 200)).toHaveLength(PASSKEY_LIMITS.starts)
    expect(statuses.at(-1)).toBe(429)
    expect((await call("POST", "/api/auth/passkey/options", { headers: from("2.2.2.2") })).status).toBe(200)
  })

  it("is stopped after 40 failures, while the owner elsewhere still gets in, by passkey or link", async () => {
    const { call, signIn, device } = await setUp()
    const junk = { id: device.id, clientDataJSON: "", authenticatorData: "", signature: "", userHandle: "" }
    const statuses: Array<number> = []
    for (let i = 0; i < PASSKEY_LIMITS.failures + 5; i++) statuses.push((await call("POST", "/api/auth/passkey", { body: junk, headers: from("6.6.6.6") })).status)
    expect(statuses.filter((s) => s === 401)).toHaveLength(PASSKEY_LIMITS.failures)
    expect(statuses.at(-1)).toBe(429)
    expect((await passkeySignIn(call, device)).status).toBe(200)
    expect(await signIn("amy@example.com")).toMatch(/^pp_session=/)
  })

  it("signing in often and successfully uses up nothing but challenges", async () => {
    const { call, device } = await setUp()
    for (let i = 0; i < PASSKEY_LIMITS.failures + 5; i++) expect((await passkeySignIn(call, device)).status).toBe(200)
  })
})
