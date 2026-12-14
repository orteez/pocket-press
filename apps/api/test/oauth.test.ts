import { ConfigProvider, Layer } from "effect"
import { generateKeyPairSync, verify } from "node:crypto"
import { HttpRouter, HttpServer } from "effect/http"
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest"
import { OidcMock } from "../../../e2e/oidc-mock.ts"
import { Accounts } from "../src/Accounts.ts"
import { ApiRoutes } from "../src/handlers.ts"
import { OAuthRoutes } from "../src/oauth.ts"
import { Mailer } from "../src/Mailer.ts"
import { FragmentStore } from "../src/FragmentStore.ts"
import { PostStore } from "../src/PostStore.ts"
import { Publishing } from "../src/Publishing.ts"
import { BlogAddress } from "../src/blog.ts"

let mock: OidcMock
beforeAll(async () => void (mock = await OidcMock.start()))
afterAll(() => mock.stop())

const apps: Array<{ dispose: () => Promise<void> }> = []
afterEach(async () => {
  mock.user = { email: "amy@example.com", verified: true }
  mock.fault = null
  await Promise.all(apps.splice(0).map((a) => a.dispose()))
})

const PUBLIC = "http://pp.test"
const makeApp = (env: Record<string, string> = {}) => {
  const full = { GOOGLE_CLIENT_ID: "client-1", GOOGLE_CLIENT_SECRET: mock.clientSecret, GOOGLE_ISSUER: mock.url, PUBLIC_URL: PUBLIC, ...env }
  const app = HttpRouter.toWebHandler(
    Layer.mergeAll(ApiRoutes, OAuthRoutes).pipe(Layer.provide([
      PostStore.layerMemory, FragmentStore.layerMemory, Publishing.layerMemory, BlogAddress.layer, Accounts.layerMemory, Mailer.layerLog, HttpServer.layerServices,
      ConfigProvider.layer(ConfigProvider.fromEnv({ env: full }))
    ])),
    { disableLogger: true }
  ) as { handler: (r: Request) => Promise<Response>; dispose: () => Promise<void> }
  apps.push(app)
  const call = (method: string, path: string, init: { cookie?: string; body?: string; json?: unknown } = {}) =>
    app.handler(new Request(`${PUBLIC}${path}`, {
      method, redirect: "manual",
      headers: {
        ...(init.cookie ? { cookie: init.cookie } : {}),
        ...(init.body ? { "content-type": "application/x-www-form-urlencoded" } : {}),
        ...(init.json ? { "content-type": "application/json" } : {})
      },
      ...(init.body ? { body: init.body } : init.json ? { body: JSON.stringify(init.json) } : {})
    }))
  /** Start, let the fake provider approve, and come back to the callback. */
  const flow = async (opts: { cookie?: "none" | "wrong"; tamperState?: boolean } = {}) => {
    const start = await call("GET", "/api/auth/google/start")
    expect(start.status).toBe(303)
    const oauthCookie = start.headers.get("set-cookie")!.split(";")[0]!
    const approve = await fetch(start.headers.get("location")!, { redirect: "manual" })
    const back = new URL(approve.headers.get("location")!)
    if (opts.tamperState) back.searchParams.set("state", "nope")
    const cookie = opts.cookie === "none" ? undefined : opts.cookie === "wrong" ? "pp_oauth=other" : oauthCookie
    return call("GET", `${back.pathname}${back.search}`, cookie ? { cookie } : {})
  }
  return { call, flow }
}

const sessionOf = (res: Response) => res.headers.get("set-cookie")?.match(/pp_session=([^;]+)/)?.[1]

describe("sign in with a provider", () => {
  it("lists the providers that are set up", async () => {
    const { call } = makeApp()
    const status = (await (await call("GET", "/api/status")).json()) as { signIn: Array<string> }
    expect(status.signIn).toEqual(["google"])
    const none = makeApp({ GOOGLE_CLIENT_ID: "" })
    expect(((await (await none.call("GET", "/api/status")).json()) as { signIn: Array<string> }).signIn).toEqual([])
  })

  it("signs in a verified email and lands on the app", async () => {
    const { call, flow } = makeApp()
    const res = await flow()
    expect(res.status).toBe(303)
    expect(res.headers.get("location")).toBe(`${PUBLIC}/`)
    const session = sessionOf(res)
    expect(session).toBeTruthy()
    const me = await call("GET", "/api/auth/me", { cookie: `pp_session=${session}` })
    expect(((await me.json()) as { email: string }).email).toBe("amy@example.com")
  })

  it("sends state, nonce and a PKCE challenge, and asks for the email", async () => {
    const { call } = makeApp()
    await call("GET", "/api/auth/google/start")
    const q = mock.authorizeRequests.at(-1)!
    expect(q.get("redirect_uri")).toBe(`${PUBLIC}/api/auth/google/callback`)
    expect(q.get("code_challenge_method")).toBe("S256")
    expect(q.get("scope")).toBe("openid email")
    expect(q.get("state")!.length).toBeGreaterThan(20)
    expect(q.get("nonce")!.length).toBeGreaterThan(20)
  })

  it("is the same account as the emailed link for that address", async () => {
    const { call, flow } = makeApp()
    const link = (await (await call("POST", "/api/auth/link", { json: { email: "Amy@Example.com" } })).json()) as { devLink: string }
    const token = new URL(link.devLink).searchParams.get("signin")!
    const verified = await call("POST", "/api/auth/verify", { json: { token } })
    const viaLink = (await verified.json()) as { userId: string }
    const viaProvider = (await (await call("GET", "/api/auth/me", { cookie: `pp_session=${sessionOf(await flow())}` })).json()) as { userId: string }
    expect(viaProvider.userId).toBe(viaLink.userId)
  })

  it("refuses an email the provider hasn't verified", async () => {
    mock.user = { email: "amy@example.com", verified: false }
    const res = await makeApp().flow()
    expect(res.headers.get("location")).toBe(`${PUBLIC}/?signin_error=unverified_email`)
    expect(sessionOf(res)).toBeUndefined()
  })

  it("accepts Apple's string form of verified", async () => {
    mock.user = { email: "amy@example.com", verified: "true" }
    expect(sessionOf(await makeApp().flow())).toBeTruthy()
  })

  it("applies the sign-in allowlist", async () => {
    const res = await makeApp({ SIGN_IN_ALLOWLIST: "someone@else.com" }).flow()
    expect(res.headers.get("location")).toBe(`${PUBLIC}/?signin_error=not_allowed`)
    expect(sessionOf(res)).toBeUndefined()
  })

  it.each(["nonce", "audience", "algorithm", "signature", "expired"] as const)("refuses a token with a bad %s", async (fault) => {
    mock.fault = fault
    const res = await makeApp().flow()
    expect(res.headers.get("location")).toBe(`${PUBLIC}/?signin_error=failed`)
    expect(sessionOf(res)).toBeUndefined()
  })

  it("refuses a callback that isn't from the browser that started it", async () => {
    for (const opts of [{ cookie: "none" }, { cookie: "wrong" }, { tamperState: true }] as const) {
      const res = await makeApp().flow(opts)
      expect(res.headers.get("location")).toBe(`${PUBLIC}/?signin_error=failed`)
      expect(sessionOf(res)).toBeUndefined()
    }
  })

  it("only lets a state be used once", async () => {
    const { call } = makeApp()
    const start = await call("GET", "/api/auth/google/start")
    const cookie = start.headers.get("set-cookie")!.split(";")[0]!
    const approve = await fetch(start.headers.get("location")!, { redirect: "manual" })
    const back = new URL(approve.headers.get("location")!)
    const first = await call("GET", `${back.pathname}${back.search}`, { cookie })
    expect(sessionOf(first)).toBeTruthy()
    const again = await call("GET", `${back.pathname}${back.search}`, { cookie })
    expect(again.headers.get("location")).toBe(`${PUBLIC}/?signin_error=failed`)
  })

  it("reports a cancelled sign-in", async () => {
    const { call } = makeApp()
    const start = await call("GET", "/api/auth/google/start")
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!
    const res = await call("GET", `/api/auth/google/callback?error=access_denied&state=${state}`, { cookie: start.headers.get("set-cookie")!.split(";")[0]! })
    expect(res.headers.get("location")).toBe(`${PUBLIC}/?signin_error=cancelled`)
  })

  it("won't run without PUBLIC_URL, which is the address registered with the provider", async () => {
    await expect(makeApp({ PUBLIC_URL: "" }).call("GET", "/api/status")).rejects.toThrow(/PUBLIC_URL/)
  })
})

describe("sign in with Apple", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString()
  const apple = { APPLE_CLIENT_ID: "com.example.web", APPLE_TEAM_ID: "TEAM123", APPLE_KEY_ID: "KEY123", APPLE_PRIVATE_KEY: pem, APPLE_ISSUER: "" }
  const sent: Array<{ header: Record<string, unknown>; claims: Record<string, unknown> }> = []

  it("posts back, with a client secret signed by the developer key", async () => {
    mock.acceptSecret = (secret) => {
      const [h, c, sig] = secret.split(".")
      const ok = verify("sha256", Buffer.from(`${h}.${c}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(sig!, "base64url"))
      sent.push({ header: JSON.parse(Buffer.from(h!, "base64url").toString()), claims: JSON.parse(Buffer.from(c!, "base64url").toString()) })
      return ok
    }
    try {
      const env = { GOOGLE_CLIENT_ID: "", ...apple, APPLE_ISSUER: mock.url }
      const { call } = makeApp(env)
      expect(((await (await call("GET", "/api/status")).json()) as { signIn: Array<string> }).signIn).toEqual(["apple"])
      const start = await call("GET", "/api/auth/apple/start")
      const location = new URL(start.headers.get("location")!)
      expect(location.searchParams.get("response_mode")).toBe("form_post")
      const cookie = start.headers.get("set-cookie")!.split(";")[0]!
      // The provider answers with a POST from its own page, as Apple does.
      const page = await (await fetch(location, { redirect: "manual" })).text()
      const field = (name: string) => new RegExp(`name=${name} value="([^"]+)"`).exec(page)![1]!
      const res = await call("POST", "/api/auth/apple/callback", { cookie, body: new URLSearchParams({ code: field("code"), state: field("state") }).toString() })
      expect(res.headers.get("location")).toBe(`${PUBLIC}/`)
      expect(sessionOf(res)).toBeTruthy()
      expect(sent[0]!.header).toMatchObject({ alg: "ES256", kid: "KEY123" })
      expect(sent[0]!.claims).toMatchObject({ iss: "TEAM123", sub: "com.example.web", aud: mock.url })
    } finally {
      mock.acceptSecret = (s) => s === mock.clientSecret
    }
  })

  it("is refused when the client secret isn't signed by our key", async () => {
    mock.acceptSecret = () => false
    try {
      const { call } = makeApp({ GOOGLE_CLIENT_ID: "", ...apple, APPLE_ISSUER: mock.url })
      const start = await call("GET", "/api/auth/apple/start")
      const cookie = start.headers.get("set-cookie")!.split(";")[0]!
      const page = await (await fetch(start.headers.get("location")!, { redirect: "manual" })).text()
      const field = (name: string) => new RegExp(`name=${name} value="([^"]+)"`).exec(page)![1]!
      const res = await call("POST", "/api/auth/apple/callback", { cookie, body: new URLSearchParams({ code: field("code"), state: field("state") }).toString() })
      expect(res.headers.get("location")).toBe(`${PUBLIC}/?signin_error=failed`)
    } finally {
      mock.acceptSecret = (s) => s === mock.clientSecret
    }
  })
})
