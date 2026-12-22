import { Context, Effect, Layer, Option } from "effect"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Accounts } from "../src/Accounts.ts"
import { MailStore } from "../src/MailStore.ts"
import { POSTMARK_BLACKHOLE, SERVICE_CHECK_MS } from "../src/Mailer.ts"
import { stores } from "./layers.ts"
import { EMAIL_ENV, fakePostmark, makeApp, refuse, settle, signInAs, tokenIn } from "./postmark.ts"

afterEach(() => void vi.useRealTimers())

const BOSS = "boss@example.com"
const OWNER = "owner@example.com"
const SECRET = "s".repeat(32)
const ENV = { ...EMAIL_ENV, SIGNUPS: "invite", ADMIN_EMAILS: BOSS, SUPER_ADMIN_EMAILS: OWNER, POSTMARK_WEBHOOK_SECRET: SECRET }
const OK = () => Response.json({ ErrorCode: 0, Message: "OK" })

type App = ReturnType<typeof makeApp>
type Postmark = ReturnType<typeof fakePostmark>
const invite = (app: App, cookie: string, email: string) => app.call("/api/admin/invites", { email }, { cookie })
const report = async (app: App, body: Record<string, unknown>) =>
  expect((await app.call("/api/webhooks/postmark", body, { authorization: `Basic ${btoa(`postmark:${SECRET}`)}` })).status).toBe(200)
const bounced = (app: App, email: string) => report(app, { RecordType: "Bounce", Type: "HardBounce", Email: email, Inactive: true, MessageStream: "outbound" })
const mailTo = (postmark: Postmark, email: string) => postmark.mail().filter((m) => m.body.To === email).map((m) => m.body.Subject)

describe("invitation emails", () => {
  it("a new invite is mailed once, with the app's address and nothing that signs anyone in", async () => {
    const postmark = fakePostmark()
    const app = makeApp(ENV, postmark.fetch)
    const boss = await signInAs(app, postmark, BOSS)
    const made = await invite(app, boss, "Friend@Example.com")
    expect([made.status, made.body.email, made.body.emailed]).toEqual([200, "friend@example.com", true])
    await vi.waitFor(() => expect(mailTo(postmark, "friend@example.com")).toEqual(["You're invited to PocketPress"]))
    const { TextBody, HtmlBody } = postmark.mail().at(-1)!.body
    expect(TextBody.match(/https?:\/\/\S+/g)).toEqual(["https://pp.test/"])
    expect(HtmlBody).toContain('href="https://pp.test/"')
    expect(`${TextBody}${HtmlBody}`).not.toContain("signin")
    expect(app.logs.join("\n")).not.toContain("friend@example.com")
    // Renewing it says so, and mails nobody.
    expect((await invite(app, boss, "friend@example.com")).body.emailed).toBe(false)
    await settle()
    expect(mailTo(postmark, "friend@example.com")).toHaveLength(1)
  })

  it("invites from before email was configured are never mailed: not at startup, not when listed or renewed", async () => {
    const accounts = await Effect.runPromise(Effect.map(Effect.scoped(Layer.build(Accounts.layerMemory)), Context.get(Accounts)))
    const by = (await Effect.runPromise(accounts.signInVerified(BOSS))).user
    for (const n of [1, 2, 3]) await Effect.runPromise(accounts.createInvite(by, `old${n}@example.com`))
    const postmark = fakePostmark()
    const app = makeApp(ENV, postmark.fetch, Layer.succeed(Accounts, accounts))
    const boss = await signInAs(app, postmark, BOSS)
    expect((await app.call("/api/admin/invites", undefined, { cookie: boss })).body).toHaveLength(3)
    expect((await invite(app, boss, "old1@example.com")).body.emailed).toBe(false)
    await settle()
    expect(postmark.mail().filter((m) => m.body.To.startsWith("old"))).toEqual([])
  })

  it("nobody is invited by mail to a server that wouldn't let them in", async () => {
    for (const env of [{ SIGNUPS: "closed" }, { SIGN_IN_ALLOWLIST: BOSS }]) {
      const postmark = fakePostmark()
      const app = makeApp({ ...ENV, ...env }, postmark.fetch)
      const boss = await signInAs(app, postmark, BOSS)
      expect((await invite(app, boss, "friend@example.com")).body.emailed).toBe(false)
      await settle()
      expect(mailTo(postmark, "friend@example.com")).toEqual([])
    }
  })
})

describe("account notices", () => {
  it("a changed password is announced; choosing the first one with a new account isn't", async () => {
    const postmark = fakePostmark()
    const app = makeApp({ ...ENV, SIGNUPS: "open" }, postmark.fetch)
    const setPassword = async (password: string) => {
      const before = postmark.mail().length
      await app.call("/api/auth/register", { email: "amy@example.com", password })
      await vi.waitFor(() => expect(postmark.mail()).toHaveLength(before + 1))
      const token = tokenIn(postmark.mail().at(-1)!.body.TextBody)
      // A wrong password changes nothing, so it announces nothing.
      expect((await app.call("/api/auth/verify", { token, password: "not that one" })).status).not.toBe(200)
      expect((await app.call("/api/auth/verify", { token, password })).status).toBe(200)
    }
    await setPassword("first password")
    await settle()
    expect(mailTo(postmark, "amy@example.com")).toEqual(["Set your PocketPress password"])
    await setPassword("second password")
    await vi.waitFor(() => expect(mailTo(postmark, "amy@example.com").at(-1)).toBe("Your PocketPress password changed"))
    expect(mailTo(postmark, "amy@example.com")).toHaveLength(3)
  })

  it("someone whose account the owner opens is told", async () => {
    const postmark = fakePostmark()
    const app = makeApp({ ...ENV, SIGNUPS: "open" }, postmark.fetch)
    await signInAs(app, postmark, "amy@example.com")
    const owner = await signInAs(app, postmark, OWNER)
    expect((await app.call("/api/admin/ghost", { email: "nobody@example.com" }, { cookie: owner })).status).toBe(409)
    expect((await app.call("/api/admin/ghost", { email: "amy@example.com" }, { cookie: owner })).status).toBe(200)
    await vi.waitFor(() => expect(mailTo(postmark, "amy@example.com")).toEqual(["Your PocketPress sign-in link", "The owner viewed your PocketPress account"]))
    expect(mailTo(postmark, "nobody@example.com")).toEqual([])
  })
})

describe("addresses that bounced or complained", () => {
  it("a hard-bounced address gets nothing more until a link is asked for, which starts it again", async () => {
    const postmark = fakePostmark()
    const app = makeApp({ ...ENV, SIGNUPS: "open" }, postmark.fetch)
    await signInAs(app, postmark, "amy@example.com")
    const owner = await signInAs(app, postmark, OWNER)
    await bounced(app, "Amy@Example.com")
    await bounced(app, "friend@example.com")
    expect((await invite(app, owner, "friend@example.com")).body.emailed).toBe(false)
    await app.call("/api/admin/ghost", { email: "amy@example.com" }, { cookie: owner })
    await settle()
    expect(mailTo(postmark, "amy@example.com")).toHaveLength(1)
    expect(mailTo(postmark, "friend@example.com")).toEqual([])
    expect(postmark.reactivated).toEqual([])

    // Postmark drops mail to the address as well, until it's told to try again.
    await signInAs(app, postmark, "amy@example.com")
    expect(postmark.reactivated).toEqual(["amy@example.com"])
    await app.call("/api/admin/ghost", { email: "amy@example.com" }, { cookie: await signInAs(app, postmark, OWNER) })
    await vi.waitFor(() => expect(mailTo(postmark, "amy@example.com").at(-1)).toBe("The owner viewed your PocketPress account"))
    // Once: the next link goes straight out.
    await signInAs(app, postmark, "amy@example.com")
    expect(postmark.reactivated).toEqual(["amy@example.com"])
  })

  it("someone who reported us as spam gets only the links they ask for", async () => {
    const postmark = fakePostmark()
    const app = makeApp({ ...ENV, SIGNUPS: "open" }, postmark.fetch)
    await signInAs(app, postmark, "amy@example.com")
    await report(app, { RecordType: "SpamComplaint", Email: "amy@example.com", MessageStream: "outbound" })
    // A bounce reported afterwards doesn't soften it.
    await bounced(app, "amy@example.com")
    await signInAs(app, postmark, "amy@example.com")
    await app.call("/api/admin/ghost", { email: "amy@example.com" }, { cookie: await signInAs(app, postmark, OWNER) })
    await settle()
    expect(mailTo(postmark, "amy@example.com")).toEqual(["Your PocketPress sign-in link", "Your PocketPress sign-in link"])
    expect(postmark.reactivated).toEqual([])
  })

  it("the note about an address is in its owner's download and goes with the account", async () => {
    const postmark = fakePostmark()
    const app = makeApp({ ...ENV, SIGNUPS: "open" }, postmark.fetch)
    const amy = await signInAs(app, postmark, "amy@example.com")
    expect((await app.call("/api/account/export", undefined, { cookie: amy })).body.emailStopped).toBeNull()
    await bounced(app, "amy@example.com")
    expect((await app.call("/api/account/export", undefined, { cookie: amy })).body.emailStopped).toEqual({ reason: "bounce", at: expect.any(String) })
    expect((await app.call("/api/account/delete", { confirm: "amy@example.com" }, { cookie: amy })).status).toBe(204)
    await signInAs(app, postmark, "amy@example.com")
    expect(postmark.reactivated).toEqual([])
  })

  it("the store: a complaint outranks a bounce, and only a bounce can be cleared", async () => {
    const out = await Effect.runPromise(Effect.gen(function* () {
      const store = yield* MailStore
      const reason = (email: string) => Effect.map(store.blockOf(email), Option.match({ onNone: () => null, onSome: (b) => b.reason }))
      const seen: Array<string | null> = [yield* reason("a@x.test")]
      yield* store.block("A@x.test", "bounce")
      yield* store.block("a@x.test", "bounce")
      seen.push(yield* reason("a@X.test"), yield* reason("b@x.test"))
      yield* store.clearBounce("A@x.test")
      seen.push(yield* reason("a@x.test"))
      yield* store.block("a@x.test", "bounce")
      yield* store.block("a@x.test", "complaint")
      yield* store.block("a@x.test", "bounce")
      yield* store.clearBounce("a@x.test")
      seen.push(yield* reason("a@x.test"))
      yield* store.forget("A@x.test")
      seen.push(yield* reason("a@x.test"))
      return seen
    }).pipe(Effect.provide(stores)))
    expect(out).toEqual([null, "bounce", null, null, "complaint", null])
  })
})

describe("when email is failing", () => {
  const MEMBER = BOSS
  const STRANGER = "stranger@example.com"
  /** What `/api/status` says before and after an outage begins and someone asks for a link for `email`. */
  const watch = async (email: string) => {
    vi.useFakeTimers({ toFake: ["Date"] })
    let up = true
    const postmark = fakePostmark(() => (up ? OK() : refuse(500, 101)()))
    const app = makeApp(ENV, postmark.fetch)
    const status = async () => (await app.call("/api/status")).body.emailFailing
    const seen = [await status()]
    up = false
    // Soon after the last check: a member's link fails, a stranger's is never sent, and nothing shows either way.
    await app.call("/api/auth/link", { email })
    await settle()
    seen.push(await status())
    vi.setSystemTime(Date.now() + SERVICE_CHECK_MS.healthy)
    await app.call("/api/auth/link", { email })
    await settle()
    seen.push(await status())
    up = true
    seen.push(await status())
    vi.setSystemTime(Date.now() + SERVICE_CHECK_MS.failing)
    await status()
    await settle()
    seen.push(await status())
    vi.useRealTimers()
    return { seen, checks: postmark.sent.filter((s) => s.body.To === POSTMARK_BLACKHOLE).length, mailed: postmark.mail().length }
  }

  it("the sign-in page hears about the service, and exactly the same whether or not the address has an account", async () => {
    const member = await watch(MEMBER)
    const stranger = await watch(STRANGER)
    expect(member.seen).toEqual([undefined, undefined, true, true, undefined])
    expect(stranger.seen).toEqual(member.seen)
    expect([member.checks, stranger.checks]).toEqual([3, 3])
    expect([member.mailed, stranger.mailed]).toEqual([2, 0])
  })

  it("a flood of link requests costs one check, not one each", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const postmark = fakePostmark()
    const app = makeApp(ENV, postmark.fetch)
    await app.call("/api/status")
    vi.setSystemTime(Date.now() + SERVICE_CHECK_MS.healthy)
    for (let i = 0; i < 100; i++) expect((await app.call("/api/auth/link", { email: `x${i}@example.com` })).status).toBe(200)
    await settle()
    expect(postmark.sent).toHaveLength(2)
  })

  it("admins see how many of the last hour's emails failed; nobody else does", async () => {
    const postmark = fakePostmark((to) => (to === "down@example.com" ? refuse(500, 101)() : to === "gone@example.com" ? refuse(422, 406)() : OK()))
    const app = makeApp({ ...ENV, SIGNUPS: "open" }, postmark.fetch)
    const boss = await signInAs(app, postmark, BOSS)
    const amy = await signInAs(app, postmark, "amy@example.com")
    await app.call("/api/auth/link", { email: "down@example.com" })
    // An address Postmark won't mail is about that address, not the service.
    await app.call("/api/auth/link", { email: "gone@example.com" })
    await vi.waitFor(() => expect(app.logs.filter((l) => /failed \(|won't send/.test(l))).toHaveLength(2))
    expect((await app.call("/api/admin/access", undefined, { cookie: boss })).body).toEqual({ admin: true, owner: false, email: { sent: 2, failed: 1 } })
    expect((await app.call("/api/admin/access", undefined, { cookie: amy })).body).toEqual({ admin: false, owner: false })
    expect(app.logs.join("\n")).not.toMatch(/(down|gone)@example\.com|signin=/)
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 61 * 60_000 })
    expect((await app.call("/api/admin/access", undefined, { cookie: boss })).body.email).toEqual({ sent: 0, failed: 0 })
  })
})

it("without email configured nothing is sent, counted or said about it", async () => {
  const postmark = fakePostmark()
  const app = makeApp({ ADMIN_EMAILS: BOSS }, postmark.fetch)
  const { devLink } = (await app.call("/api/auth/link", { email: BOSS })).body as { devLink: string }
  const boss = (await app.call("/api/auth/verify", { token: new URL(devLink).searchParams.get("signin") })).cookie!
  const made = (await invite(app, boss, "friend@example.com")).body
  expect(Object.keys(made).sort()).toEqual(["createdAt", "createdBy", "email", "expiresAt", "inviteId"])
  expect((await app.call("/api/admin/access", undefined, { cookie: boss })).body).toEqual({ admin: true, owner: false })
  expect((await app.call("/api/status")).body).not.toHaveProperty("emailFailing")
  await settle()
  expect(postmark.sent).toEqual([])
})
