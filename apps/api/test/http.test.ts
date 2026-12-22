import { ConfigProvider, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ApiRoutes } from "../src/handlers.ts"
import { stores, usingPostgres } from "./layers.ts"
import { Effect } from "effect"
import { Mailer, noMail } from "../src/Mailer.ts"
import { settle } from "./postmark.ts"
import { BlogAddress } from "../src/blog.ts"

/** The real routes, in-process, against fresh in-memory stores, over plain fetch Requests. */
const apps: Array<{ dispose: () => Promise<void> }> = []
afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.dispose()))
})

const makeApp = (env: Record<string, string> = {}, mailer: Layer.Layer<Mailer> = Mailer.layerLog) => {
  const config = ConfigProvider.layer(ConfigProvider.fromEnv({ env }))
  const app = HttpRouter.toWebHandler(
    ApiRoutes.pipe(Layer.provide([stores.pipe(Layer.provide(config)), BlogAddress.layer, mailer, HttpServer.layerServices, config])),
    { disableLogger: true }
  ) as { handler: (r: Request) => Promise<Response>; dispose: () => Promise<void> }
  apps.push(app)
  const call = (method: string, path: string, opts: { body?: unknown; cookie?: string; headers?: Record<string, string> } = {}) =>
    app.handler(new Request(`http://pp.test${path}`, {
      method,
      headers: {
        ...(opts.body === undefined ? {} : { "content-type": "application/json" }),
        ...(opts.cookie ? { cookie: opts.cookie } : {}),
        ...opts.headers
      },
      ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) })
    }))
  /** Full magic-link round trip; returns the session cookie. */
  const signIn = async (email: string) => {
    const link = await call("POST", "/api/auth/link", { body: { email } })
    const { devLink } = (await link.json()) as { devLink: string }
    const token = new URL(devLink).searchParams.get("signin")!
    const res = await call("POST", "/api/auth/verify", { body: { token } })
    const cookie = res.headers.get("set-cookie")!.split(";")[0]!
    return cookie
  }
  return { call, signIn }
}

const t = "2026-01-01T00:00:00.000Z"
const block = (id: string, text: string) => ({
  id, type: "paragraph", rev: 0, activeId: `${id}_v`,
  variants: [{ id: `${id}_v`, content: [{ text }], source: "human", createdAt: t }]
})
const syncBody = (title: string, text: string) => ({
  title, order: ["b1"], ops: [{ opId: `o_${title}`, blockId: "b1", baseRev: 0, block: block("b1", text) }]
})

describe("status", () => {
  it("is public and reports test-mode storage", async () => {
    const res = await makeApp().call("GET", "/api/status")
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ storage: usingPostgres ? "postgres" : "memory" })
  })
})

describe("sign-in", () => {
  it("returns a link for this server and sets an httpOnly session cookie", async () => {
    const { call } = makeApp()
    const link = await call("POST", "/api/auth/link", { body: { email: "Me@Example.com" } })
    expect(link.status).toBe(200)
    const { devLink } = (await link.json()) as { devLink: string }
    expect(devLink).toMatch(/^http:\/\/pp\.test\/\?signin=/)

    const verify = await call("POST", "/api/auth/verify", { body: { token: new URL(devLink).searchParams.get("signin") } })
    expect(verify.status).toBe(200)
    expect(await verify.json()).toMatchObject({ email: "me@example.com" })
    const setCookie = verify.headers.get("set-cookie")!
    expect(setCookie).toMatch(/^pp_session=/)
    expect(setCookie).toMatch(/HttpOnly/i)
    expect(setCookie).toMatch(/SameSite=Lax/i)
    expect(setCookie).not.toMatch(/Secure/i)

    const me = await call("GET", "/api/auth/me", { cookie: setCookie.split(";")[0]! })
    expect(await me.json()).toMatchObject({ email: "me@example.com" })
  })

  it("uses PUBLIC_URL for links and marks the cookie Secure on https", async () => {
    const { call } = makeApp({ PUBLIC_URL: "https://write.example.com/" })
    const { devLink } = (await (await call("POST", "/api/auth/link", { body: { email: "a@b.co" }, headers: { host: "evil.test" } })).json()) as { devLink: string }
    expect(devLink).toMatch(/^https:\/\/write\.example\.com\/\?signin=/)
    const verify = await call("POST", "/api/auth/verify", { body: { token: new URL(devLink).searchParams.get("signin") } })
    expect(verify.headers.get("set-cookie")).toMatch(/Secure/i)
  })

  it("rejects a used link", async () => {
    const { call } = makeApp()
    const { devLink } = (await (await call("POST", "/api/auth/link", { body: { email: "a@b.co" } })).json()) as { devLink: string }
    const token = new URL(devLink).searchParams.get("signin")
    expect((await call("POST", "/api/auth/verify", { body: { token } })).status).toBe(200)
    const again = await call("POST", "/api/auth/verify", { body: { token } })
    expect(again.status).toBe(400)
    expect(await again.json()).toMatchObject({ _tag: "InvalidSignInLink" })
  })

  it("rejects malformed emails", async () => {
    expect((await makeApp().call("POST", "/api/auth/link", { body: { email: "not an email" } })).status).toBe(400)
  })

  it("honours SIGN_IN_ALLOWLIST", async () => {
    const { call } = makeApp({ SIGN_IN_ALLOWLIST: "@team.org" })
    expect((await call("POST", "/api/auth/link", { body: { email: "me@team.org" } })).status).toBe(200)
    const no = await call("POST", "/api/auth/link", { body: { email: "me@else.org" } })
    expect(no.status).toBe(403)
    expect(await no.json()).toMatchObject({ _tag: "EmailNotAllowed" })
  })

  it("a link that sets a password asks for it, and password sign-in follows the allowlist", async () => {
    const { call } = makeApp({ SIGN_IN_ALLOWLIST: "@team.org" })
    const { devLink } = (await (await call("POST", "/api/auth/register", { body: { email: "me@team.org", password: "long enough" } })).json()) as { devLink: string }
    const token = new URL(devLink).searchParams.get("signin")
    const bare = await call("POST", "/api/auth/verify", { body: { token } })
    expect(bare.status).toBe(401)
    expect(await bare.json()).toMatchObject({ _tag: "PasswordNeeded" })
    expect((await call("POST", "/api/auth/verify", { body: { token, password: "long enough" } })).status).toBe(200)
    expect((await call("POST", "/api/auth/password", { body: { email: "me@team.org", password: "long enough" } })).status).toBe(200)
    expect((await call("POST", "/api/auth/password", { body: { email: "me@else.org", password: "long enough" } })).status).toBe(401)
  })

  it("rate-limits link requests with 429", async () => {
    const { call } = makeApp()
    const statuses = []
    for (let i = 0; i < 6; i++) statuses.push((await call("POST", "/api/auth/link", { body: { email: "a@b.co" } })).status)
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429])
  })

  it("signs out: the session stops working and the cookie is cleared", async () => {
    const { call, signIn } = makeApp()
    const cookie = await signIn("a@b.co")
    const out = await call("POST", "/api/auth/sign-out", { cookie })
    expect(out.status).toBe(204)
    expect(out.headers.get("set-cookie")).toMatch(/Max-Age=0/i)
    expect((await call("GET", "/api/auth/me", { cookie })).status).toBe(401)
  })
})

describe("cross-site requests", () => {
  it("refuses a write whose Origin is another site, even with a valid session", async () => {
    const { call, signIn } = makeApp()
    const cookie = await signIn("a@example.com")
    const evil = await call("PUT", "/api/settings", { body: { ai: false }, cookie, headers: { origin: "https://evil.pp.test" } })
    expect(evil.status).toBe(403)
    expect(await (await call("GET", "/api/settings", { cookie })).json()).toEqual({ ai: true })
    const own = await call("PUT", "/api/settings", { body: { ai: false }, cookie, headers: { origin: "http://pp.test" } })
    expect(own.status).toBe(200)
    // Reads, and a null Origin on a read, are not writes.
    expect((await call("GET", "/api/settings", { cookie, headers: { origin: "https://evil.pp.test" } })).status).toBe(200)
    expect((await call("POST", "/api/auth/sign-out", { cookie, headers: { origin: "null" } })).status).toBe(403)
  })
  it("refuses an oversized body, even to an endpoint with no sign-in", async () => {
    const { call } = makeApp()
    expect((await call("POST", "/api/auth/link", { body: { email: "a@example.com", pad: "x".repeat(9_000_000) } })).status).toBe(413)
    expect((await call("POST", "/api/auth/link", { body: { email: "a@example.com" } })).status).toBe(200)
  })
  it("sends basic security headers", async () => {
    const res = await makeApp().call("GET", "/api/status")
    expect(res.headers.get("x-content-type-options")).toBe("nosniff")
    expect(res.headers.get("x-frame-options")).toBe("DENY")
    expect(res.headers.get("referrer-policy")).toBeTruthy()
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'")
  })
})

describe("with a real mailer", () => {
  it("rate limiting doesn't reveal which emails are members", async () => {
    const sent: Array<string> = []
    const mailer = Layer.succeed(Mailer, Mailer.of({ ...noMail, kind: "email", sendSignInLink: (e) => Effect.sync(() => void sent.push(e)) }))
    const { call } = makeApp({ SIGNUPS: "invite", ADMIN_EMAILS: "boss@example.com", PUBLIC_URL: "https://pp.test" }, mailer)
    const statuses = async (email: string) => {
      const out: Array<number> = []
      for (let i = 0; i < 8; i++) out.push((await call("POST", "/api/auth/link", { body: { email } })).status)
      return out
    }
    // Strangers always get the same quiet answer; so must the admin, however many times they ask.
    expect(new Set(await statuses("stranger@example.com"))).toEqual(new Set([200]))
    expect(new Set(await statuses("boss@example.com"))).toEqual(new Set([200]))
    // Links go out after the answer, so give the last one (and any that shouldn't be sent) time to.
    await vi.waitFor(() => expect(sent.length).toBeGreaterThanOrEqual(5))
    await settle()
    expect(sent.filter((e) => e === "boss@example.com").length).toBe(5)
    expect(sent).not.toContain("stranger@example.com")
  })
})

describe("posts", () => {
  it("need a session", async () => {
    const { call } = makeApp()
    for (const [method, path] of [["GET", "/api/posts"], ["GET", "/api/posts/p1"], ["DELETE", "/api/posts/p1"]] as const) {
      const res = await call(method, path)
      expect(res.status, `${method} ${path}`).toBe(401)
    }
    expect((await call("POST", "/api/posts/p1/sync", { body: syncBody("x", "y") })).status).toBe(401)
    expect((await call("GET", "/api/posts", { cookie: "pp_session=forged" })).status).toBe(401)
  })

  it("create by syncing, list, read back, delete", async () => {
    const { call, signIn } = makeApp()
    const cookie = await signIn("a@b.co")
    const sync = await call("POST", "/api/posts/p1/sync", { cookie, body: syncBody("Hello world", "First words here") })
    expect(sync.status).toBe(200)
    const body = (await sync.json()) as { results: Array<{ status: string }>; post: unknown }
    expect(body.results[0]!.status).toBe("Accepted")
    expect(body.post).toMatchObject({ postId: "p1", title: "Hello world", slug: "hello-world", excerpt: "First words here" })

    const list = (await (await call("GET", "/api/posts", { cookie })).json()) as Array<{ postId: string }>
    expect(list.map((p) => p.postId)).toEqual(["p1"])
    const got = (await (await call("GET", "/api/posts/p1", { cookie })).json()) as { blocks: Array<{ rev: number }> }
    expect(got.blocks[0]!.rev).toBe(1)

    expect((await call("DELETE", "/api/posts/p1", { cookie })).status).toBe(204)
    const gone = await call("GET", "/api/posts/p1", { cookie })
    expect(gone.status).toBe(404)
    expect(await gone.json()).toMatchObject({ _tag: "PostNotFound", postId: "p1" })
  })

  it("are private to their writer", async () => {
    const { call, signIn } = makeApp()
    const alice = await signIn("alice@b.co")
    const bob = await signIn("bob@b.co")
    await call("POST", "/api/posts/p1/sync", { cookie: alice, body: syncBody("Alice's", "secret") })

    expect(await (await call("GET", "/api/posts", { cookie: bob })).json()).toEqual([])
    expect((await call("GET", "/api/posts/p1", { cookie: bob })).status).toBe(404)
    expect((await call("POST", "/api/posts/p1/sync", { cookie: bob, body: syncBody("Bob's", "overwrite") })).status).toBe(404)
    await call("DELETE", "/api/posts/p1", { cookie: bob })
    const still = (await (await call("GET", "/api/posts/p1", { cookie: alice })).json()) as { title: string }
    expect(still.title).toBe("Alice's")
  })

  it("reject malformed payloads and too many versions", async () => {
    const { call, signIn } = makeApp()
    const cookie = await signIn("a@b.co")
    expect((await call("POST", "/api/posts/p1/sync", { cookie, body: { order: "b1", ops: [] } })).status).toBe(400)
    const b = block("b1", "x")
    const variants = Array.from({ length: 6 }, (_, i) => ({ ...b.variants[0]!, id: `v${i}` }))
    const res = await call("POST", "/api/posts/p1/sync", {
      cookie, body: { order: ["b1"], ops: [{ opId: "o1", blockId: "b1", baseRev: 0, block: { ...b, variants, activeId: "v0" } }] }
    })
    expect(res.status).toBe(400)
  })
})

describe("fragments", () => {
  const frag = (text: string, updatedAt = t, usedIn: string | null = null) => ({ text, createdAt: t, updatedAt, usedIn })

  it("need a session", async () => {
    const { call } = makeApp()
    expect((await call("GET", "/api/fragments")).status).toBe(401)
    expect((await call("PUT", "/api/fragments/f1", { body: frag("x") })).status).toBe(401)
  })

  it("save, list, update, delete", async () => {
    const { call, signIn } = makeApp()
    const cookie = await signIn("a@b.co")
    const saved = await call("PUT", "/api/fragments/f1", { cookie, body: frag("first thought") })
    expect(await saved.json()).toEqual({ fragmentId: "f1", ...frag("first thought") })
    // Saving twice is harmless: the device picks the id.
    await call("PUT", "/api/fragments/f1", { cookie, body: frag("first thought") })
    await call("PUT", "/api/fragments/f2", { cookie, body: { ...frag("second"), createdAt: "2026-01-02T00:00:00.000Z" } })
    const list = (await (await call("GET", "/api/fragments", { cookie })).json()) as Array<{ fragmentId: string }>
    expect(list.map((f) => f.fragmentId)).toEqual(["f2", "f1"])

    const later = "2026-01-03T00:00:00.000Z"
    const updated = await call("PUT", "/api/fragments/f1", { cookie, body: frag("first thought, used", later, "p1") })
    expect(await updated.json()).toMatchObject({ text: "first thought, used", usedIn: "p1", createdAt: t })

    expect((await call("DELETE", "/api/fragments/f1", { cookie })).status).toBe(204)
    const after = (await (await call("GET", "/api/fragments", { cookie })).json()) as Array<{ fragmentId: string }>
    expect(after.map((f) => f.fragmentId)).toEqual(["f2"])
  })

  it("keep the later edit when an older one arrives late", async () => {
    const { call, signIn } = makeApp()
    const cookie = await signIn("a@b.co")
    await call("PUT", "/api/fragments/f1", { cookie, body: frag("newer", "2026-01-05T00:00:00.000Z") })
    const stale = await call("PUT", "/api/fragments/f1", { cookie, body: frag("older", "2026-01-04T00:00:00.000Z") })
    expect(await stale.json()).toMatchObject({ text: "newer" })
  })

  it("are private to their writer", async () => {
    const { call, signIn } = makeApp()
    const alice = await signIn("alice@b.co")
    const bob = await signIn("bob@b.co")
    await call("PUT", "/api/fragments/f1", { cookie: alice, body: frag("alice's note") })
    expect(await (await call("GET", "/api/fragments", { cookie: bob })).json()).toEqual([])
    await call("PUT", "/api/fragments/f1", { cookie: bob, body: frag("bob overwrites", "2027-01-01T00:00:00.000Z") })
    await call("DELETE", "/api/fragments/f1", { cookie: bob })
    expect(await (await call("GET", "/api/fragments", { cookie: alice })).json()).toMatchObject([{ text: "alice's note" }])
    expect(await (await call("GET", "/api/fragments", { cookie: bob })).json()).toEqual([])
  })

  it("refuse oversized text", async () => {
    const { call, signIn } = makeApp()
    const cookie = await signIn("a@b.co")
    expect((await call("PUT", "/api/fragments/f1", { cookie, body: frag("x".repeat(10_001)) })).status).toBe(400)
  })
})

describe("dev tools", () => {
  it("are off unless DEV_TOOLS is set: 404, and status says so", async () => {
    const { call } = makeApp()
    expect(await (await call("GET", "/api/status")).json()).toMatchObject({ devTools: false })
    const res = await call("POST", "/api/dev/sign-in", { body: {} })
    expect(res.status).toBe(404)
    expect(res.headers.get("set-cookie")).toBeNull()
  })

  it("stay off with a real mailer even if DEV_TOOLS is set", async () => {
    const mailer = Layer.succeed(Mailer, Mailer.of({ ...noMail, kind: "email", sendSignInLink: () => Effect.void }))
    const { call } = makeApp({ DEV_TOOLS: "1", PUBLIC_URL: "https://pp.test" }, mailer)
    expect(await (await call("GET", "/api/status")).json()).toMatchObject({ devTools: false })
    expect((await call("POST", "/api/dev/sign-in", { body: {} })).status).toBe(404)
  })

  it.runIf(usingPostgres)("stay off with a database even if DEV_TOOLS is set", async () => {
    const { call } = makeApp({ DEV_TOOLS: "1" })
    expect(await (await call("GET", "/api/status")).json()).toMatchObject({ storage: "postgres", devTools: false })
    const res = await call("POST", "/api/dev/sign-in", { body: {} })
    expect(res.status).toBe(404)
    expect(res.headers.get("set-cookie")).toBeNull()
  })

  // Only ever on with the in-memory store, so these two can't run against Postgres.
  it.skipIf(usingPostgres)("sign in without a link, as the default test writer or a given email", async () => {
    const { call } = makeApp({ DEV_TOOLS: "1" })
    expect(await (await call("GET", "/api/status")).json()).toMatchObject({ devTools: true })
    const res = await call("POST", "/api/dev/sign-in", { body: {} })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ email: "dev@pocketpress.test" })
    const cookie = res.headers.get("set-cookie")!.split(";")[0]!
    expect(await (await call("GET", "/api/auth/me", { cookie })).json()).toMatchObject({ email: "dev@pocketpress.test" })

    const other = await call("POST", "/api/dev/sign-in", { body: { email: "Someone@Example.com" } })
    expect(await other.json()).toMatchObject({ email: "someone@example.com" })
  })

  it.skipIf(usingPostgres)("seed sample posts once per writer, and only for that writer", async () => {
    const { call, signIn } = makeApp({ DEV_TOOLS: "1" })
    const res = await call("POST", "/api/dev/sign-in", { body: { seed: true } })
    const cookie = res.headers.get("set-cookie")!.split(";")[0]!
    const posts = (await (await call("GET", "/api/posts", { cookie })).json()) as Array<{ title: string }>
    expect(posts.length).toBeGreaterThanOrEqual(4)
    expect(posts.map((p) => p.title)).toContain("Notes from the 7:42")

    const again = await call("POST", "/api/dev/seed", { cookie })
    expect(await again.json()).toEqual({ created: 0, skipped: posts.length })

    const someoneElse = await signIn("other@example.com")
    expect(await (await call("GET", "/api/posts", { cookie: someoneElse })).json()).toEqual([])
    expect(await (await call("POST", "/api/dev/seed", { cookie: someoneElse })).json()).toEqual({ created: posts.length, skipped: 0 })
  })

  it("seeding needs a session", async () => {
    expect((await makeApp({ DEV_TOOLS: "1" }).call("POST", "/api/dev/seed")).status).toBe(401)
  })
})
