import { ConfigProvider, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { afterEach, describe, expect, it } from "vitest"
import { BlogAddress, BlogRoutes } from "../src/blog.ts"
import { ApiRoutes } from "../src/handlers.ts"
import { LegalRoutes } from "../src/legal.ts"
import { McpRoutes } from "../src/mcp.ts"
import { Mailer } from "../src/Mailer.ts"
import { stores } from "./layers.ts"

const apps: Array<{ dispose: () => Promise<void> }> = []
afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.dispose()))
})

const BOSS = "boss@example.com"

const makeApp = (env: Record<string, string> = {}) => {
  const config = ConfigProvider.layer(ConfigProvider.fromEnv({ env: { ADMIN_EMAILS: BOSS, TRUSTED_PROXY_HOPS: "1", ...env } }))
  const app = HttpRouter.toWebHandler(
    Layer.mergeAll(ApiRoutes, BlogRoutes, LegalRoutes, McpRoutes).pipe(Layer.provide([
      stores.pipe(Layer.provide(config)), BlogAddress.layer.pipe(Layer.provide(config)), Mailer.layerLog, HttpServer.layerServices, config
    ])),
    { disableLogger: true }
  ) as unknown as { handler: (r: Request) => Promise<Response>; dispose: () => Promise<void> }
  apps.push(app)
  const call = (method: string, path: string, opts: { body?: unknown; form?: Record<string, string>; cookie?: string; headers?: Record<string, string> } = {}) =>
    app.handler(new Request(`http://pp.test${path}`, {
      method,
      headers: {
        ...(opts.body === undefined ? {} : { "content-type": "application/json" }),
        ...(opts.form === undefined ? {} : { "content-type": "application/x-www-form-urlencoded" }),
        ...(opts.cookie ? { cookie: opts.cookie } : {}), ...opts.headers
      },
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : opts.form !== undefined ? { body: new URLSearchParams(opts.form).toString() } : {})
    }))
  const signIn = async (email: string) => {
    const { devLink } = (await (await call("POST", "/api/auth/link", { body: { email } })).json()) as { devLink: string }
    const res = await call("POST", "/api/auth/verify", { body: { token: new URL(devLink).searchParams.get("signin") } })
    return res.headers.get("set-cookie")!.split(";")[0]!
  }
  return { call, signIn }
}

const t = "2026-01-01T00:00:00.000Z"
const para = (id: string, text: string) => ({
  id, type: "paragraph", rev: 0, activeId: `${id}_v`, variants: [{ id: `${id}_v`, content: [{ text }], source: "human", createdAt: t }]
})

/** A writer with a blog, one post (published) and one inbox note. */
const writer = async (app: ReturnType<typeof makeApp>, email: string, handle: string) => {
  const cookie = await app.signIn(email)
  expect((await app.call("PUT", "/api/blog", { cookie, body: { handle, title: "Slow Notes", description: "Mornings", themeId: "paper" } })).status).toBe(200)
  const sync = await app.call("POST", "/api/posts/p1/sync", {
    cookie, body: { title: "Kettle time", order: ["b1"], ops: [{ opId: "o1", blockId: "b1", baseRev: 0, block: para("b1", "Water, then patience.") }] }
  })
  const { post } = (await sync.json()) as { post: { version: number } }
  expect((await app.call("POST", "/api/posts/p1/publish", { cookie, body: { expectedVersion: post.version, themeId: null } })).status).toBe(200)
  expect((await app.call("PUT", "/api/fragments/f1", { cookie, body: { text: "an idea", createdAt: t, updatedAt: t, usedIn: null } })).status).toBe(200)
  return cookie
}

describe("the legal pages", () => {
  it("serve Terms and Privacy as drafts, and the report form, with no sign-in", async () => {
    const app = makeApp()
    for (const path of ["/terms", "/privacy", "/report?blog=amy"]) {
      const res = await app.call("GET", path)
      expect(res.status, path).toBe(200)
      expect(res.headers.get("content-type")).toContain("text/html")
    }
    expect(await (await app.call("GET", "/terms")).text()).toContain("not been reviewed by a lawyer")
    expect(await (await app.call("GET", "/report?blog=amy&page=kettle")).text()).toContain('value="amy"')
  })

  it("show the configured company and contact, and escape them", async () => {
    const app = makeApp({ LEGAL_NAME: "Acme <b>LLC", CONTACT_EMAIL: "legal@acme.test" })
    const html = await (await app.call("GET", "/privacy")).text()
    expect(html).toContain("Email: Postmark")
    expect(html).toContain("<strong>Draft.</strong>")
    expect(html).not.toContain("once chosen")
    expect(html).toContain("Acme &lt;b&gt;LLC")
    expect(html).toContain("legal@acme.test")
    expect(html).not.toContain("<b>LLC")
  })
})

describe("downloading everything", () => {
  it("returns the account, blog, posts, published posts, inbox and token names, and needs a session", async () => {
    const app = makeApp()
    expect((await app.call("GET", "/api/account/export")).status).toBe(401)
    const cookie = await writer(app, "amy@example.com", "amy")
    await app.call("POST", "/api/tokens", { cookie, body: { name: "Claude" } })
    const data = (await (await app.call("GET", "/api/account/export", { cookie })).json()) as Record<string, any>
    expect(data.account.email).toBe("amy@example.com")
    expect(data.blog.handle).toBe("amy")
    expect(data.posts).toHaveLength(1)
    expect(JSON.stringify(data.posts[0])).toContain("Water, then patience.")
    expect(data.published).toHaveLength(1)
    expect(data.fragments).toHaveLength(1)
    expect(data.assistantTokens.map((x: { name: string }) => x.name)).toEqual(["Claude"])
    expect(JSON.stringify(data)).not.toMatch(/ppt_|token_hash|passwordHash/)
  })

  it("never includes anyone else's data", async () => {
    const app = makeApp()
    await writer(app, "amy@example.com", "amy")
    const bo = await app.signIn("bo@example.com")
    const data = (await (await app.call("GET", "/api/account/export", { cookie: bo })).json()) as Record<string, any>
    expect(data.posts).toHaveLength(0)
    expect(data.blog).toBeNull()
    expect(data.fragments).toHaveLength(0)
  })
})

describe("deleting an account", () => {
  it("asks for the email typed back, and does nothing otherwise", async () => {
    const app = makeApp()
    const cookie = await writer(app, "amy@example.com", "amy")
    expect((await app.call("POST", "/api/account/delete", { cookie, body: { confirm: "someone@else.com" } })).status).toBe(400)
    expect((await app.call("GET", "/api/posts", { cookie })).status).toBe(200)
    expect(((await (await app.call("GET", "/api/posts", { cookie })).json()) as Array<unknown>)).toHaveLength(1)
  })

  it("erases the session, posts, inbox, blog and public pages, and frees the address", async () => {
    const app = makeApp()
    const cookie = await writer(app, "amy@example.com", "amy")
    expect((await app.call("GET", "/@amy/kettle-time")).status).toBe(200)
    expect((await app.call("POST", "/api/account/delete", { cookie, body: { confirm: " Amy@Example.com " } })).status).toBe(204)

    expect((await app.call("GET", "/api/posts", { cookie })).status).toBe(401)
    expect((await app.call("GET", "/@amy/kettle-time")).status).toBe(404)
    expect((await app.call("GET", "/@amy")).status).toBe(404)

    // Signing up again with the same email starts empty; and the address can be claimed by someone else.
    const again = await app.signIn("amy@example.com")
    expect(await (await app.call("GET", "/api/posts", { cookie: again })).json()).toEqual([])
    expect(await (await app.call("GET", "/api/fragments", { cookie: again })).json()).toEqual([])
    expect(await (await app.call("GET", "/api/blog", { cookie: again })).json()).toBeNull()
    const bo = await app.signIn("bo@example.com")
    expect((await app.call("PUT", "/api/blog", { cookie: bo, body: { handle: "amy", title: "Bo", description: "", themeId: "paper" } })).status).toBe(200)
  })

  it("leaves other people's accounts alone", async () => {
    const app = makeApp()
    const amy = await writer(app, "amy@example.com", "amy")
    const bo = await app.signIn("bo@example.com")
    await app.call("POST", "/api/posts/p9/sync", { cookie: bo, body: { title: "Bo's", order: ["b1"], ops: [{ opId: "o1", blockId: "b1", baseRev: 0, block: para("b1", "mine") }] } })
    expect((await app.call("POST", "/api/account/delete", { cookie: amy, body: { confirm: "amy@example.com" } })).status).toBe(204)
    expect(((await (await app.call("GET", "/api/posts", { cookie: bo })).json()) as Array<unknown>)).toHaveLength(1)
  })

  it("ends the account's access tokens too", async () => {
    const app = makeApp()
    const cookie = await app.signIn("amy@example.com")
    const { token } = (await (await app.call("POST", "/api/tokens", { cookie, body: { name: "x" } })).json()) as { token: string }
    const mcp = () => app.call("POST", "/mcp", { body: {}, headers: { authorization: `Bearer ${token}` } })
    expect((await mcp()).status).not.toBe(401)
    await app.call("POST", "/api/account/delete", { cookie, body: { confirm: "amy@example.com" } })
    expect((await mcp()).status).toBe(401)
  })
})

describe("reporting a blog", () => {
  const report = (app: ReturnType<typeof makeApp>, fields: Record<string, string> = {}, ip = "9.9.9.1") =>
    app.call("POST", "/report", { form: { blog: "amy", reason: "copyright", details: "That is my essay.", contact: "me@x.test", ...fields }, headers: { "x-forwarded-for": ip } })

  it("lets anyone file one, shows it to admins only, and keeps it through takedown and restore", async () => {
    const app = makeApp()
    await writer(app, "amy@example.com", "amy")
    const res = await report(app, { page: "kettle-time" })
    expect(res.status).toBe(200)
    expect(await res.text()).toContain("Thank you")

    const nobody = await app.signIn("bo@example.com")
    expect((await app.call("GET", "/api/admin/reports", { cookie: nobody })).status).toBe(403)
    const boss = await app.signIn(BOSS)
    const list = (await (await app.call("GET", "/api/admin/reports", { cookie: boss })).json()) as Array<Record<string, any>>
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ handle: "amy", postSlug: "kettle-time", reason: "copyright", details: "That is my essay.", contact: "me@x.test", takenDown: false })

    expect((await app.call("PUT", "/api/admin/blogs/amy/takedown", { cookie: nobody, body: { takenDown: true } })).status).toBe(403)
    expect((await app.call("PUT", "/api/admin/blogs/amy/takedown", { cookie: boss, body: { takenDown: true } })).status).toBe(204)
    for (const path of ["/@amy", "/@amy/kettle-time", "/@amy/feed.xml"]) {
      const gone = await app.call("GET", path)
      expect(gone.status, path).toBe(410)
      expect(gone.headers.get("x-robots-tag")).toBe("noindex")
    }
    // The writer is untouched: still signed in, drafts intact.
    const amy = await app.signIn("amy@example.com")
    expect(((await (await app.call("GET", "/api/posts", { cookie: amy })).json()) as Array<unknown>)).toHaveLength(1)
    expect((await (await app.call("GET", "/api/admin/reports", { cookie: boss })).json() as Array<{ takenDown: boolean }>)[0]!.takenDown).toBe(true)

    expect((await app.call("PUT", "/api/admin/blogs/amy/takedown", { cookie: boss, body: { takenDown: false } })).status).toBe(204)
    expect((await app.call("GET", "/@amy/kettle-time")).status).toBe(200)

    const id = list[0]!.reportId
    expect((await app.call("POST", `/api/admin/reports/${id}/resolve`, { cookie: boss })).status).toBe(204)
    const after = (await (await app.call("GET", "/api/admin/reports", { cookie: boss })).json()) as Array<Record<string, any>>
    expect(after[0]!.resolvedAt).toBeTruthy()
  })

  it("puts a Report link in every blog page's footer, pointing at the form", async () => {
    const app = makeApp()
    await writer(app, "amy@example.com", "amy")
    const html = await (await app.call("GET", "/@amy/kettle-time")).text()
    expect(html).toContain('href="http://pp.test/report?blog=amy&amp;page=kettle-time"')
    expect(await (await app.call("GET", "/@amy")).text()).toContain('href="http://pp.test/report?blog=amy"')
  })

  it("refuses an unknown blog on takedown, keeps nothing from a bot, and slows a flood", async () => {
    const app = makeApp()
    await writer(app, "amy@example.com", "amy")
    const boss = await app.signIn(BOSS)
    expect((await app.call("PUT", "/api/admin/blogs/nope/takedown", { cookie: boss, body: { takenDown: true } })).status).toBe(404)

    expect((await report(app, { website: "http://spam.test" }, "9.9.9.2")).status).toBe(200)
    expect((await report(app, { details: "" }, "9.9.9.2")).status).toBe(400)
    expect((await (await app.call("GET", "/api/admin/reports", { cookie: boss })).json() as Array<unknown>)).toHaveLength(0)

    for (let i = 0; i < 5; i++) expect((await report(app, {}, "9.9.9.3")).status).toBe(200)
    expect((await report(app, {}, "9.9.9.3")).status).toBe(429)
    expect((await report(app, {}, "9.9.9.4")).status).toBe(200)
  })

  it("turns a cross-site form post away", async () => {
    // The origin check lives in the server's middleware stack (security.ts); covered by its own tests for /api.
    const { isSameOrigin } = await import("../src/security.ts")
    expect(isSameOrigin("https://evil.test", ["pp.test"])).toBe(false)
    expect(isSameOrigin("http://pp.test", ["pp.test"])).toBe(true)
  })
})
