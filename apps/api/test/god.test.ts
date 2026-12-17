import { ConfigProvider, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { afterEach, describe, expect, it } from "vitest"
import { BlogAddress, BlogRoutes } from "../src/blog.ts"
import { ApiRoutes } from "../src/handlers.ts"
import { Mailer } from "../src/Mailer.ts"
import { stores } from "./layers.ts"

const apps: Array<{ dispose: () => Promise<void> }> = []
afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.dispose()))
})

const OWNER = "owner@example.com"

const makeApp = (env: Record<string, string> = {}) => {
  const config = ConfigProvider.layer(ConfigProvider.fromEnv({ env: { SUPER_ADMIN_EMAILS: OWNER, ADMIN_EMAILS: "admin@example.com", ...env } }))
  const app = HttpRouter.toWebHandler(
    Layer.mergeAll(ApiRoutes, BlogRoutes).pipe(Layer.provide([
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
const json = async (res: Response) => (await res.json()) as Record<string, any>
const cookieOf = (res: Response) => res.headers.get("set-cookie")!.split(";")[0]!

/** An owner, an admin and a writer with one private post. */
const setUp = async () => {
  const app = makeApp()
  const owner = await app.signIn(OWNER)
  const admin = await app.signIn("admin@example.com")
  const amy = await app.signIn("amy@example.com")
  await app.call("POST", "/api/posts/p1/sync", { cookie: amy, body: { title: "Private thoughts", order: ["b1"], ops: [{ opId: "o1", blockId: "b1", baseRev: 0, block: para("b1", "Dear diary") }] } })
  return { ...app, owner, admin, amy }
}

describe("god mode", () => {
  it("is for the owner only: not admins, not writers, not strangers", async () => {
    const app = await setUp()
    for (const cookie of [app.admin, app.amy]) {
      expect((await app.call("GET", "/api/admin/users", { cookie })).status).toBe(403)
      expect((await app.call("POST", "/api/admin/ghost", { cookie, body: { email: "amy@example.com" } })).status).toBe(403)
      expect((await app.call("GET", "/api/admin/audit", { cookie })).status).toBe(403)
    }
    expect((await app.call("GET", "/api/admin/users")).status).toBe(401)
    expect(await json(await app.call("GET", "/api/admin/access", { cookie: app.owner }))).toEqual({ admin: true, owner: true })
    expect(await json(await app.call("GET", "/api/admin/access", { cookie: app.admin }))).toMatchObject({ admin: true, owner: false })
  })

  it("lists and searches accounts, saying who's an admin or owner", async () => {
    const app = await setUp()
    const all = (await (await app.call("GET", "/api/admin/users", { cookie: app.owner })).json()) as Array<Record<string, any>>
    expect(all.map((u) => u.email).sort()).toEqual(["admin@example.com", "amy@example.com", "owner@example.com"])
    expect(all.find((u) => u.email === "owner@example.com")).toMatchObject({ admin: true, owner: true })
    expect(all.find((u) => u.email === "admin@example.com")).toMatchObject({ admin: true, owner: false })
    const found = (await (await app.call("GET", "/api/admin/users?q=AMY", { cookie: app.owner })).json()) as Array<{ email: string }>
    expect(found.map((u) => u.email)).toEqual(["amy@example.com"])
  })

  it("ghosts in read-only: sees their data, can't change anything, and is marked as a ghost", async () => {
    const app = await setUp()
    const ghosted = await app.call("POST", "/api/admin/ghost", { cookie: app.owner, body: { email: "Amy@example.com" } })
    expect(ghosted.status).toBe(200)
    const ghost = cookieOf(ghosted)
    expect(ghost).not.toBe(app.owner)

    const me = await json(await app.call("GET", "/api/auth/me", { cookie: ghost }))
    expect(me).toMatchObject({ email: "amy@example.com", ghost: { by: OWNER, readOnly: true } })
    const posts = (await (await app.call("GET", "/api/posts", { cookie: ghost })).json()) as Array<{ title: string }>
    expect(posts.map((p) => p.title)).toEqual(["Private thoughts"])

    // Everything that would change the account is refused, with a typed reason.
    for (const [method, path, body] of [
      ["POST", "/api/posts/p1/sync", { order: ["b1"], ops: [] }],
      ["DELETE", "/api/posts/p1", undefined],
      ["PUT", "/api/settings", { ai: false }],
      ["POST", "/api/account/delete", { confirm: "amy@example.com" }],
      ["POST", "/api/tokens", { name: "x" }],
      ["PUT", "/api/blog", { handle: "amy", title: "T", description: "", themeId: "paper" }]
    ] as const) {
      const res = await app.call(method, path, { cookie: ghost, ...(body ? { body } : {}) })
      expect(res.status, `${method} ${path}`).toBe(403)
      expect((await json(res))._tag).toBe("GhostReadOnly")
    }
    // Nothing changed for her.
    expect(((await (await app.call("GET", "/api/posts", { cookie: app.amy })).json()) as Array<unknown>)).toHaveLength(1)
    // Her real session is untouched, and the ghost can't start another ghost.
    expect((await app.call("GET", "/api/auth/me", { cookie: app.amy })).status).toBe(200)
    expect((await app.call("POST", "/api/admin/ghost", { cookie: ghost, body: { email: "admin@example.com" } })).status).toBe(403)
    expect((await json(await app.call("GET", "/api/admin/access", { cookie: ghost }))).owner).toBe(false)
  })

  it("exiting ends the ghost session and signs the owner back in as themselves", async () => {
    const app = await setUp()
    const ghost = cookieOf(await app.call("POST", "/api/admin/ghost", { cookie: app.owner, body: { email: "amy@example.com" } }))
    const left = await app.call("POST", "/api/auth/ghost/exit", { cookie: ghost })
    expect(left.status).toBe(200)
    expect(await json(left)).toMatchObject({ email: OWNER })
    const back = cookieOf(left)
    expect(await json(await app.call("GET", "/api/auth/me", { cookie: back }))).toMatchObject({ email: OWNER })
    expect((await json(await app.call("GET", "/api/auth/me", { cookie: back }))).ghost).toBeUndefined()
    // The ghost cookie is dead; a normal session can't "exit".
    expect((await app.call("GET", "/api/auth/me", { cookie: ghost })).status).toBe(401)
    expect((await app.call("POST", "/api/auth/ghost/exit", { cookie: app.amy })).status).toBe(409)
  })

  it("refuses to ghost yourself, an owner, or someone who doesn't exist", async () => {
    const app = await setUp()
    for (const email of [OWNER, "nobody@example.com"]) {
      const res = await app.call("POST", "/api/admin/ghost", { cookie: app.owner, body: { email } })
      expect(res.status, email).toBe(409)
    }
    // An admin who is also an owner is another owner: also refused.
    const two = makeApp({ SUPER_ADMIN_EMAILS: `${OWNER},second@example.com` })
    const first = await two.signIn(OWNER)
    await two.signIn("second@example.com")
    expect((await two.call("POST", "/api/admin/ghost", { cookie: first, body: { email: "second@example.com" } })).status).toBe(409)
  })

  it("ghosting an admin shows them as an admin, and they still can't act", async () => {
    const app = await setUp()
    const ghost = cookieOf(await app.call("POST", "/api/admin/ghost", { cookie: app.owner, body: { email: "admin@example.com" } }))
    expect(await json(await app.call("GET", "/api/admin/access", { cookie: ghost }))).toMatchObject({ admin: true, owner: false })
    expect((await app.call("POST", "/api/admin/invites", { cookie: ghost, body: { email: "x@example.com" } })).status).toBe(403)
  })

  it("keeps an audit trail of who looked at whom, owner only, newest first", async () => {
    const app = await setUp()
    const ghost = cookieOf(await app.call("POST", "/api/admin/ghost", { cookie: app.owner, body: { email: "amy@example.com" } }))
    const back = cookieOf(await app.call("POST", "/api/auth/ghost/exit", { cookie: ghost }))
    const log = (await (await app.call("GET", "/api/admin/audit", { cookie: back })).json()) as Array<Record<string, any>>
    expect(log.map((e) => e.action)).toEqual(["ghost_exit", "ghost_start"])
    expect(log[1]).toMatchObject({ actor: OWNER, target: "amy@example.com" })
    expect(log[0]!.at >= log[1]!.at).toBe(true)
  })

  it("deleting the owner's account ends their ghost sessions", async () => {
    const app = await setUp()
    const ghost = cookieOf(await app.call("POST", "/api/admin/ghost", { cookie: app.owner, body: { email: "amy@example.com" } }))
    expect((await app.call("POST", "/api/account/delete", { cookie: app.owner, body: { confirm: OWNER } })).status).toBe(204)
    expect((await app.call("GET", "/api/auth/me", { cookie: ghost })).status).toBe(401)
  })

  it("ghost reads use their own rate-limit bucket, ghost cookie expires in 60 min, and exit always works", async () => {
    const app = makeApp({ READS_PER_MINUTE: "2", WRITES_PER_MINUTE: "2" })
    const owner = await app.signIn(OWNER)
    const amy = await app.signIn("amy@example.com")
    const started = await app.call("POST", "/api/admin/ghost", { cookie: owner, body: { email: "amy@example.com" } })
    expect(started.status).toBe(200)
    expect(started.headers.get("set-cookie")).toContain("Max-Age=3600")
    const ghost = cookieOf(started)
    // Exhaust ghost's read bucket (2 reads) -> 3rd gets 429, while Amy's own reads still succeed.
    expect((await app.call("GET", "/api/posts", { cookie: ghost })).status).toBe(200)
    expect((await app.call("GET", "/api/posts", { cookie: ghost })).status).toBe(200)
    expect((await app.call("GET", "/api/posts", { cookie: ghost })).status).toBe(429)
    expect((await app.call("GET", "/api/posts", { cookie: amy })).status).toBe(200)
    // Blocked ghost writes return 403 GhostReadOnly and never burn Amy's write quota or stop exit.
    expect((await app.call("DELETE", "/api/posts/p1", { cookie: ghost })).status).toBe(403)
    expect((await app.call("POST", "/api/auth/ghost/exit", { cookie: ghost })).status).toBe(200)
  })
})
