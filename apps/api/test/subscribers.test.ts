import { afterEach, describe, expect, it, vi } from "vitest"
import { settle } from "./postmark.ts"
import { makeApp } from "./subscribe-app.ts"

afterEach(() => void vi.useRealTimers())

type App = ReturnType<typeof makeApp>
const list = async (app: App, cookie: string) => (await app.api("GET", "/subscribers", cookie)).body
const signUp = (app: App, email: string, o: Parameters<App["post"]>[2] = {}, path = "/@amy/subscribe") => app.post(path, { email }, o)

describe("joining a blog's email list", () => {
  it("a post ends with a plain form, under a CSP that lets it post only to the blog", async () => {
    const app = makeApp()
    await app.publish(await app.writer())
    const page = await app.get("/@amy/kettle-time")
    expect(page.status).toBe(200)
    expect(page.text).toContain('<form class="subscribe" method="post" action="/@amy/subscribe">')
    expect(page.text).not.toContain("<script")
    const csp = page.headers.get("content-security-policy")!
    expect(csp).toContain("default-src 'none'")
    expect(csp).toContain("form-action 'self'")
    // Only where the form is.
    const home = await app.get("/@amy")
    expect(home.headers.get("content-security-policy")).toContain("form-action 'none'")
    expect(home.text).not.toContain("<form")
  })

  it("a reader is added only after confirming, and opening the link doesn't confirm", async () => {
    const app = makeApp()
    const cookie = await app.writer()
    const answered = await signUp(app, "  Reader@Example.com ")
    expect(answered.status).toBe(200)
    expect(answered.text).toContain("Check your email")
    expect(answered.headers.get("content-security-policy")).toContain("form-action 'none'")
    const { confirm, message } = await app.linksTo("reader@example.com")
    expect(message.TrackLinks).toBe("None")
    expect(await list(app, cookie)).toEqual({ signUpForm: true, subscribers: [], pending: 1 })

    // A mail scanner opening the link changes nothing.
    const opened = await app.get(confirm)
    expect(opened.status).toBe(200)
    expect(opened.headers.get("referrer-policy")).toBe("no-referrer")
    expect((await list(app, cookie)).pending).toBe(1)

    expect((await app.post(confirm)).text).toContain("You&#39;re on the list")
    expect((await app.post(confirm)).status).toBe(200)
    const after = await list(app, cookie)
    expect(after.pending).toBe(0)
    expect(after.subscribers).toEqual([{ email: "reader@example.com", status: "confirmed", confirmedAt: expect.any(String) }])
  })

  it("nothing the writer typed goes into the email, so a blog's name can't carry an advert", async () => {
    const app = makeApp()
    await app.writer("amy", "Cheap watches at evil.example")
    await signUp(app, "victim@example.com")
    const { message } = await app.linksTo("victim@example.com")
    expect(`${message.Subject}${message.TextBody}${message.HtmlBody}`).not.toContain("watches")
    expect(message.TextBody).toContain("https://pp.test/@amy")
  })

  it("the answer is the same for a new, a waiting and a subscribed address", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const app = makeApp()
    await app.writer()
    const first = await signUp(app, "reader@example.com")
    await app.linksTo("reader@example.com")
    vi.setSystemTime(Date.now() + 16 * 60_000)
    const waiting = await signUp(app, "reader@example.com")
    await app.post((await app.linksTo("reader@example.com", 2)).confirm)
    vi.setSystemTime(Date.now() + 16 * 60_000)
    const subscribed = await signUp(app, "reader@example.com")
    await settle()
    expect([waiting.status, waiting.text]).toEqual([first.status, first.text])
    expect([subscribed.status, subscribed.text]).toEqual([first.status, first.text])
    expect(app.confirmations("reader@example.com")).toHaveLength(2)
  })

  it("a link lapses after 7 days, and the address is then forgotten", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const app = makeApp()
    const cookie = await app.writer()
    await signUp(app, "reader@example.com")
    const { confirm, unsubscribe } = await app.linksTo("reader@example.com")
    vi.setSystemTime(Date.now() + 7 * 24 * 60 * 60_000 + 1000)
    expect((await app.get(confirm)).status).toBe(404)
    expect((await app.post(confirm)).status).toBe(404)
    expect(await list(app, cookie)).toEqual({ signUpForm: true, subscribers: [], pending: 0 })
    // The next sign-up clears it out.
    await signUp(app, "other@example.com")
    await app.linksTo("other@example.com")
    expect((await app.get(unsubscribe)).text).toContain("You&#39;re not on the list")
  })

  it("unsubscribing takes a button press, keeps the status, and the address can be deleted", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const app = makeApp()
    const cookie = await app.writer()
    await signUp(app, "reader@example.com")
    const { confirm, unsubscribe } = await app.linksTo("reader@example.com")
    await app.post(confirm)

    expect((await app.get(unsubscribe)).status).toBe(200)
    expect((await list(app, cookie)).subscribers[0].status).toBe("confirmed")
    // What a mail app's own button sends: no Origin, no cookie.
    const done = await app.post(unsubscribe, { "List-Unsubscribe": "One-Click" }, { origin: null })
    expect(done.status).toBe(200)
    expect((await list(app, cookie)).subscribers).toEqual([{ email: "reader@example.com", status: "unsubscribed", confirmedAt: expect.any(String), unsubscribedAt: expect.any(String) }])
    // The old confirmation link can't put them back.
    expect((await app.post(confirm)).status).toBe(404)

    // Signing up again changes nothing until it's confirmed.
    vi.setSystemTime(Date.now() + 16 * 60_000)
    await signUp(app, "reader@example.com")
    const again = await app.linksTo("reader@example.com", 2)
    expect((await list(app, cookie)).subscribers[0].status).toBe("unsubscribed")
    await app.post(again.confirm)
    expect((await list(app, cookie)).subscribers).toEqual([{ email: "reader@example.com", status: "confirmed", confirmedAt: expect.any(String) }])

    await app.post(again.unsubscribe)
    expect((await app.post(again.unsubscribe, { erase: "1" })).text).toContain("Address deleted")
    expect(await list(app, cookie)).toEqual({ signUpForm: true, subscribers: [], pending: 0 })
  })

  it("unsubscribing before confirming deletes the address outright", async () => {
    const app = makeApp()
    const cookie = await app.writer()
    await signUp(app, "reader@example.com")
    const { confirm, unsubscribe } = await app.linksTo("reader@example.com")
    expect((await app.post(unsubscribe)).text).toContain("Address deleted")
    expect((await app.post(confirm)).status).toBe(404)
    expect(await list(app, cookie)).toEqual({ signUpForm: true, subscribers: [], pending: 0 })
  })

  it("each writer sees only their own list, and signed-out people see none", async () => {
    const app = makeApp()
    const amy = await app.writer()
    const bob = await app.writer("bob", "Bob")
    await signUp(app, "reader@example.com")
    await app.post((await app.linksTo("reader@example.com")).confirm)
    expect((await list(app, amy)).subscribers).toHaveLength(1)
    expect((await list(app, bob)).subscribers).toEqual([])
    expect((await app.get("/api/subscribers")).status).toBe(401)
  })

  it("on a blog subdomain the form posts to the blog itself, the one thing it accepts", async () => {
    const app = makeApp({ BLOG_DOMAIN: "blogs.test" })
    const cookie = await app.writer()
    await app.publish(cookie)
    expect((await app.get("/kettle-time", "amy.blogs.test")).text).toContain('method="post" action="/subscribe"')
    const answered = await signUp(app, "reader@example.com", { host: "amy.blogs.test" }, "/subscribe")
    expect(answered.status).toBe(200)
    const { confirm, body } = await app.linksTo("reader@example.com")
    expect(body).toContain("https://amy.blogs.test")
    expect((await app.post(confirm)).status).toBe(200)
    expect((await list(app, cookie)).subscribers).toHaveLength(1)
    expect((await app.post("/kettle-time", {}, { host: "amy.blogs.test" })).status).toBe(405)
    expect((await signUp(app, "reader@example.com", {}, "/@amy/subscribe")).status).toBe(404)
  })

  it("a taken-down blog takes no sign-ups and confirms none, but can still be left", async () => {
    const app = makeApp({ ADMIN_EMAILS: "boss@example.com", SIGNUPS: "open" })
    await app.writer()
    await signUp(app, "reader@example.com")
    const { confirm, unsubscribe } = await app.linksTo("reader@example.com")
    const boss = await app.signIn("boss@example.com")
    expect((await app.api("PUT", "/admin/blogs/amy/takedown", boss, { takenDown: true })).status).toBe(204)
    expect((await signUp(app, "other@example.com")).status).toBe(410)
    expect((await app.post(confirm)).status).toBe(410)
    expect((await app.post(unsubscribe)).status).toBe(200)
  })

  it("without an email service there is no form and nothing is accepted", async () => {
    const app = makeApp({ POSTMARK_TOKEN: "", MAIL_FROM: "" })
    const signedIn = await app.send("POST", "https://pp.test/api/auth/link", { body: JSON.stringify({ email: "amy@example.com" }), type: "application/json" })
    const token = new URL(JSON.parse(signedIn.text).devLink).searchParams.get("signin")
    const verified = await app.send("POST", "https://pp.test/api/auth/verify", { body: JSON.stringify({ token }), type: "application/json" })
    const cookie = verified.headers.get("set-cookie")!.split(";")[0]!
    await app.api("PUT", "/blog", cookie, { handle: "amy", title: "Slow Notes", description: "", themeId: "paper" })
    await app.publish(cookie)
    const page = await app.get("/@amy/kettle-time")
    expect(page.text).not.toContain("<form")
    expect(page.headers.get("content-security-policy")).toContain("form-action 'none'")
    expect((await signUp(app, "reader@example.com")).status).toBe(404)
    expect((await list(app, cookie)).signUpForm).toBe(false)
  })

  it("the privacy page says what happens to a reader's address", async () => {
    const page = await makeApp().get("/privacy")
    expect(page.text).toContain("If you join a blog's email list")
    expect(page.text).toContain("deleted after 7 days")
  })
})

describe("the list goes with the account", () => {
  it("the account download has the list and the lists you're on; deleting removes both", async () => {
    const app = makeApp()
    const amy = await app.writer()
    const bob = await app.writer("bob", "Bob")
    await signUp(app, "reader@example.com")
    await app.post((await app.linksTo("reader@example.com")).confirm)
    await signUp(app, "waiting@example.com", { ip: "2.2.2.2" })
    await app.linksTo("waiting@example.com")
    // Amy reads Bob's blog.
    await signUp(app, "amy@example.com", { ip: "3.3.3.3" }, "/@bob/subscribe")
    const joined = await app.linksTo("amy@example.com")
    await app.post(joined.confirm)

    const data = (await app.api("GET", "/account/export", amy)).body
    expect(data.subscribers).toEqual([{ email: "reader@example.com", status: "confirmed", confirmedAt: expect.any(String) }])
    expect(data.pendingSubscribers).toBe(1)
    expect(data.subscriptions).toEqual([{ blog: "bob", subscriber: { email: "amy@example.com", status: "confirmed", confirmedAt: expect.any(String) } }])
    expect(JSON.stringify(data)).not.toContain("waiting@example.com")

    const { unsubscribe } = await app.linksTo("reader@example.com")
    expect((await app.api("POST", "/account/delete", amy, { confirm: "amy@example.com" })).status).toBe(204)
    expect((await list(app, bob)).subscribers).toEqual([])
    expect((await app.get(unsubscribe)).text).toContain("You&#39;re not on the list")
  })
})
