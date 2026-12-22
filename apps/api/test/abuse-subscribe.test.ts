import { afterEach, describe, expect, it, vi } from "vitest"
import { SUBSCRIBE_LIMITS } from "../src/subscribe.ts"
import { settle } from "./postmark.ts"
import { makeApp } from "./subscribe-app.ts"

afterEach(() => void vi.useRealTimers())

const PATH = "/@amy/subscribe"
const WINDOW = 15 * 60_000
type App = ReturnType<typeof makeApp>
const readerMail = (app: App) => app.postmark.mail().filter((m) => m.body.Subject === "Confirm your subscription")

describe("a stranger using the sign-up form to flood inboxes", () => {
  it("is stopped after a few from one address, without stopping other readers", async () => {
    const app = makeApp()
    await app.writer()
    const codes: Array<number> = []
    for (let i = 0; i < 20; i++) codes.push((await app.post(PATH, { email: `v${i}@example.com` }, { ip: "6.6.6.6" })).status)
    expect(codes.filter((c) => c === 200)).toHaveLength(SUBSCRIBE_LIMITS.perClient)
    expect(codes.filter((c) => c === 429)).toHaveLength(20 - SUBSCRIBE_LIMITS.perClient)
    expect((await app.post(PATH, { email: "honest@example.com" })).status).toBe(200)
    await settle()
    expect(readerMail(app)).toHaveLength(SUBSCRIBE_LIMITS.perClient + 1)
  })

  it("can't mail one person over and over from many addresses, and learns nothing by trying", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const app = makeApp()
    await app.writer()
    await app.writer("bob", "Bob")
    const answers = new Set<string>()
    const attack = async (path: string, n: number) => {
      for (let i = 0; i < n; i++) {
        const res = await app.post(path, { email: "victim@example.com" }, { ip: `7.7.${path.length}.${i}` })
        answers.add(`${res.status} ${res.text.replace(/\/@bob|Bob|\/@amy|Slow Notes/g, "")}`)
      }
      await settle()
    }
    await attack(PATH, 5)
    expect(readerMail(app)).toHaveLength(SUBSCRIBE_LIMITS.perAddressAndBlog)
    for (let i = 0; i < 6; i++) {
      vi.setSystemTime(Date.now() + WINDOW + 1)
      await attack(PATH, 1)
      await attack("/@bob/subscribe", 1)
    }
    expect(readerMail(app)).toHaveLength(SUBSCRIBE_LIMITS.perAddressPerDay)
    expect(answers.size).toBe(1)
  })

  it("can't use one blog, or the whole server, past a ceiling", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const app = makeApp()
    await app.writer()
    let n = 0
    const flood = async (count: number) => {
      const codes: Array<number> = []
      for (let i = 0; i < count; i++) { n++; codes.push((await app.post(PATH, { email: `v${n}@example.com` }, { ip: `8.${n >> 8}.${n & 255}.1` })).status) }
      return codes.filter((c) => c === 200).length
    }
    expect(await flood(SUBSCRIBE_LIMITS.perBlog + 10)).toBe(SUBSCRIBE_LIMITS.perBlog)
    vi.setSystemTime(Date.now() + WINDOW + 1)
    expect(await flood(5)).toBe(5)
  })

  it("can't run the whole server's mail past its daily ceiling, whatever the blog", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const app = makeApp({ SIGNUPS: "open" })
    const handles = ["aaa", "bbb", "ccc", "ddd"]
    for (const h of handles) await app.writer(h, h)
    let accepted = 0
    let n = 0
    // Ten rounds of the most four blogs can take in a window would be 1,200.
    for (let round = 0; round < 10; round++) {
      for (const h of handles) {
        for (let i = 0; i < SUBSCRIBE_LIMITS.perBlog; i++) {
          n++
          if ((await app.post(`/@${h}/subscribe`, { email: `v${n}@example.com` }, { ip: `9.${n >> 8}.${n & 255}.1` })).status === 200) accepted++
        }
      }
      if (round === 0) expect(accepted).toBe(SUBSCRIBE_LIMITS.total)
      vi.setSystemTime(Date.now() + WINDOW + 1)
    }
    expect(accepted).toBe(SUBSCRIBE_LIMITS.totalPerDay)
  }, 60_000)

  it("can't sign its visitors up from another site", async () => {
    const app = makeApp()
    await app.writer()
    expect((await app.post(PATH, { email: "a@example.com" }, { origin: "https://evil.example" })).status).toBe(403)
    expect((await app.post(PATH, { email: "a@example.com" }, { origin: "null" })).status).toBe(403)
    await settle()
    expect(readerMail(app)).toEqual([])
  })

  it("a bot that fills in the hidden field gets the same answer and no mail", async () => {
    const app = makeApp()
    await app.writer()
    const res = await app.post(PATH, { email: "a@example.com", website: "http://spam.example" })
    expect([res.status, res.text.includes("Check your email")]).toEqual([200, true])
    await settle()
    expect(readerMail(app)).toEqual([])
  })

  it("an address that reported us or bounced isn't mailed or kept", async () => {
    const app = makeApp({ POSTMARK_WEBHOOK_SECRET: "s".repeat(32) })
    const cookie = await app.writer()
    await app.send("POST", "https://pp.test/api/webhooks/postmark", {
      body: JSON.stringify({ RecordType: "SpamComplaint", Email: "cross@example.com", MessageStream: "outbound" }), type: "application/json",
      headers: { authorization: `Basic ${btoa(`postmark:${"s".repeat(32)}`)}` }
    })
    expect((await app.post(PATH, { email: "cross@example.com" })).status).toBe(200)
    await settle()
    expect(readerMail(app)).toEqual([])
    expect((await app.api("GET", "/subscribers", cookie)).body.pending).toBe(0)
  })

  it("malformed sign-ups get a 4xx, never a 500, and mail nobody", async () => {
    const app = makeApp()
    await app.writer()
    const bad = [
      "", "nobody", "a@b", "a@example.com, b@example.com", "a@example.com\r\nBcc: b@example.com", "=cmd@example.com", "+1@example.com",
      `${"a".repeat(65)}@example.com`, `a@${"b".repeat(300)}.com`, '"a"@example.com', "<a@example.com>"
    ]
    let ip = 0
    for (const email of bad) expect((await app.post(PATH, { email }, { ip: `3.3.3.${ip++}` })).status, email).toBe(400)
    expect((await app.send("POST", `https://pp.test${PATH}`, { body: `email=${"x".repeat(40_000)}`, type: "application/x-www-form-urlencoded" })).status).toBe(400)
    expect((await app.send("POST", `https://pp.test${PATH}`, { body: "{", type: "application/json" })).status).toBe(400)
    expect((await app.post("/@nobody/subscribe", { email: "a@example.com" })).status).toBe(404)
    expect((await app.post("/@admin/subscribe", { email: "a@example.com" })).status).toBe(404)
    await settle()
    expect(readerMail(app)).toEqual([])
  })

  it("guessing at emailed links is slowed down and finds nothing", async () => {
    const app = makeApp()
    await app.writer()
    for (const path of ["/subscribe/confirm", "/subscribe/confirm?token=", "/subscribe/confirm?token=%00", `/subscribe/confirm?token=${"x".repeat(5000)}`]) {
      expect((await app.post(path, {}, { ip: "4.4.4.4" })).status, path.slice(0, 40)).toBe(404)
      expect((await app.get(path)).status).toBe(404)
    }
    for (const token of ["%00", "%27%3B--", "x".repeat(5000)]) {
      expect((await app.get(`/unsubscribe?token=${token}`)).status).toBe(200)
      expect((await app.post(`/unsubscribe?token=${token}`, { erase: "1" }, { ip: "4.4.4.5" })).status).toBe(200)
    }
    const codes: Array<number> = []
    for (let i = 0; i < SUBSCRIBE_LIMITS.linksPerClient + 10; i++) codes.push((await app.post(`/unsubscribe?token=guess${i}`, {}, { ip: "5.5.5.5" })).status)
    expect(codes.filter((c) => c === 429)).toHaveLength(10)
    expect((await app.post("/unsubscribe?token=x", {}, { ip: "1.2.3.4" })).status).toBe(200)
  })

  it("never writes a reader's address to the log", async () => {
    const app = makeApp()
    await app.writer()
    await app.post(PATH, { email: "private@example.com" })
    await app.linksTo("private@example.com")
    expect(app.logs.join("\n")).not.toContain("private@example.com")
  })
})
