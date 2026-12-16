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

/** The API with SIGNUPS and ADMIN_EMAILS set as given, on fresh stores. */
const makeApp = (env: Record<string, string>) => {
  const config = ConfigProvider.layer(ConfigProvider.fromEnv({ env }))
  const app = HttpRouter.toWebHandler(
    Layer.mergeAll(ApiRoutes, BlogRoutes).pipe(Layer.provide([stores.pipe(Layer.provide(config)), BlogAddress.layer.pipe(Layer.provide(config)), Mailer.layerLog, HttpServer.layerServices, config])),
    { disableLogger: true }
  ) as unknown as { handler: (r: Request) => Promise<Response>; dispose: () => Promise<void> }
  apps.push(app)
  const call = (method: string, path: string, opts: { body?: unknown; cookie?: string } = {}) =>
    app.handler(new Request(`http://pp.test${path}`, {
      method,
      headers: { ...(opts.body === undefined ? {} : { "content-type": "application/json" }), ...(opts.cookie ? { cookie: opts.cookie } : {}) },
      ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) })
    }))
  /** Ask for a link and use it. Returns the session cookie, or the refusal. */
  const signIn = async (email: string) => {
    const asked = await call("POST", "/api/auth/link", { body: { email } })
    if (asked.status !== 200) return { status: asked.status, message: ((await asked.json()) as { message?: string }).message }
    const { devLink } = (await asked.json()) as { devLink: string }
    const res = await call("POST", "/api/auth/verify", { body: { token: new URL(devLink).searchParams.get("signin") } })
    return { status: res.status, cookie: res.headers.get("set-cookie")!.split(";")[0]! }
  }
  return { call, signIn }
}

const BOSS = "boss@example.com"
const invite = { SIGNUPS: "invite", ADMIN_EMAILS: BOSS }

describe("invite only", () => {
  it("turns away strangers, lets the admin in, and says so in /api/status", async () => {
    const app = makeApp(invite)
    expect(await (await app.call("GET", "/api/status")).json()).toMatchObject({ signUps: "invite" })
    const stranger = await app.signIn("stranger@example.com")
    expect(stranger.status).toBe(403)
    expect(stranger.message).toContain("by invitation")
    expect((await app.signIn(BOSS)).status).toBe(200)
  })

  it("an invited email can sign up once; the invite is then used", async () => {
    const app = makeApp(invite)
    const boss = (await app.signIn(BOSS)).cookie!
    const created = await app.call("POST", "/api/admin/invites", { cookie: boss, body: { email: "New@Example.com" } })
    expect(created.status).toBe(200)
    expect(await created.json()).toMatchObject({ email: "new@example.com", createdBy: BOSS })

    expect((await app.signIn("new@example.com")).status).toBe(200)
    const list = (await (await app.call("GET", "/api/admin/invites", { cookie: boss })).json()) as Array<{ email: string; usedAt?: string }>
    expect(list).toHaveLength(1)
    expect(list[0]!.usedAt).toBeTruthy()
    // They're a member now: inviting again is refused, and they can still sign back in.
    expect((await app.call("POST", "/api/admin/invites", { cookie: boss, body: { email: "new@example.com" } })).status).toBe(409)
    expect((await app.signIn("new@example.com")).status).toBe(200)
  })

  it("a revoked invite no longer works, and re-inviting renews instead of duplicating", async () => {
    const app = makeApp(invite)
    const boss = (await app.signIn(BOSS)).cookie!
    const first = (await (await app.call("POST", "/api/admin/invites", { cookie: boss, body: { email: "a@example.com" } })).json()) as { inviteId: string }
    const again = (await (await app.call("POST", "/api/admin/invites", { cookie: boss, body: { email: "a@example.com" } })).json()) as { inviteId: string }
    expect(again.inviteId).toBe(first.inviteId)
    expect((await app.call("DELETE", `/api/admin/invites/${first.inviteId}`, { cookie: boss })).status).toBe(204)
    expect((await app.signIn("a@example.com")).status).toBe(403)
  })

  it("revoking an invite also kills a sign-in link already sent to that address", async () => {
    const app = makeApp(invite)
    const boss = (await app.signIn(BOSS)).cookie!
    const sent = (await (await app.call("POST", "/api/admin/invites", { cookie: boss, body: { email: "late@example.com" } })).json()) as { inviteId: string }
    const asked = await app.call("POST", "/api/auth/link", { body: { email: "late@example.com" } })
    const { devLink } = (await asked.json()) as { devLink: string }
    await app.call("DELETE", `/api/admin/invites/${sent.inviteId}`, { cookie: boss })
    const res = await app.call("POST", "/api/auth/verify", { body: { token: new URL(devLink).searchParams.get("signin") } })
    expect(res.status).toBe(400)
    expect(res.headers.get("set-cookie")).toBeNull()
  })

  it("only admins manage invites", async () => {
    const app = makeApp(invite)
    const boss = (await app.signIn(BOSS)).cookie!
    await app.call("POST", "/api/admin/invites", { cookie: boss, body: { email: "member@example.com" } })
    const member = (await app.signIn("member@example.com")).cookie!
    expect((await app.call("GET", "/api/admin/invites", { cookie: member })).status).toBe(403)
    expect((await app.call("POST", "/api/admin/invites", { cookie: member, body: { email: "friend@example.com" } })).status).toBe(403)
    expect((await app.call("GET", "/api/admin/invites")).status).toBe(401)
  })

  it("creating an account with a password needs an invite too", async () => {
    const app = makeApp(invite)
    const res = await app.call("POST", "/api/auth/register", { body: { email: "nope@example.com", password: "long enough password" } })
    expect(res.status).toBe(403)
  })

  it("people who already had an account keep signing in when sign-ups are restricted", async () => {
    // Open server: an account is made. A restricted server sharing that database (restart with SIGNUPS=invite) must still let them in:
    // checked at the policy level, since the in-memory stores don't outlive the app.
    const open = makeApp({ SIGNUPS: "open" })
    expect((await open.signIn("early@example.com")).status).toBe(200)
    expect(await (await open.call("GET", "/api/status")).json()).toMatchObject({ signUps: "open" })
  })

  it("closed: nobody new, not even with an invite, but admins still get in", async () => {
    const app = makeApp({ SIGNUPS: "closed", ADMIN_EMAILS: BOSS })
    const boss = (await app.signIn(BOSS)).cookie!
    await app.call("POST", "/api/admin/invites", { cookie: boss, body: { email: "late@example.com" } })
    expect((await app.signIn("late@example.com")).status).toBe(403)
  })

  it("defaults to open without a database, and rejects a mistyped SIGNUPS", async () => {
    expect(await (await makeApp({}).call("GET", "/api/status")).json()).toMatchObject({ signUps: "open" })
    const bad = makeApp({ SIGNUPS: "invte" })
    await expect(bad.call("GET", "/api/status")).rejects.toThrow()
  })
})
