import { afterEach, describe, expect, it, vi } from "vitest"
import { WEBHOOK_LIMITS } from "../src/postmarkWebhook.ts"
import { EMAIL_ENV, fakePostmark, makeApp } from "./postmark.ts"

afterEach(() => void vi.useRealTimers())

const PATH = "/api/webhooks/postmark"
const SECRET = "0123456789abcdef0123456789abcdef"
const ENV = { ...EMAIL_ENV, ADMIN_EMAILS: "boss@example.com", SIGNUPS: "open", POSTMARK_WEBHOOK_SECRET: SECRET, TRUSTED_PROXY_HOPS: "1", EXPORTS_PER_HOUR: "100" }
const basic = (password: string, name = "postmark") => ({ authorization: `Basic ${btoa(`${name}:${password}`)}` })
const BOUNCE = { RecordType: "Bounce", MessageStream: "outbound", ID: 42, Type: "HardBounce", TypeCode: 1, Email: "amy@example.com", From: "hello@mail.test", Inactive: true, CanActivate: true, Subject: "Your sign-in link", Details: "smtp;550 no such user", BouncedAt: "2026-12-22T10:00:00Z" }

/** Amy's account, and what the server has noted about mail to her. */
const setUp = async (env: Record<string, string> = ENV) => {
  const app = makeApp(env, fakePostmark().fetch)
  const post = (body: unknown, headers: Record<string, string> = basic(SECRET)) => app.call(PATH, body, headers)
  return { ...app, post }
}
const withAmy = async () => {
  const postmark = fakePostmark()
  const app = makeApp(ENV, postmark.fetch)
  await app.call("/api/auth/link", { email: "amy@example.com" })
  await vi.waitFor(() => expect(postmark.mail()).toHaveLength(1))
  const token = new URL(/https:\/\/\S+/.exec(postmark.mail()[0]!.body.TextBody)![0]).searchParams.get("signin")
  const cookie = (await app.call("/api/auth/verify", { token })).cookie!
  const noted = async () => (await app.call("/api/account/export", undefined, { cookie })).body.emailStopped?.reason ?? null
  return { ...app, noted, post: (body: unknown, headers: Record<string, string> = basic(SECRET)) => app.call(PATH, body, headers) }
}

describe("the Postmark webhook and strangers", () => {
  it("doesn't exist without a secret, or without email", async () => {
    const { POSTMARK_WEBHOOK_SECRET: _, ...noSecret } = ENV
    expect((await (await setUp(noSecret)).post(BOUNCE)).status).toBe(404)
    expect((await (await setUp({ POSTMARK_WEBHOOK_SECRET: SECRET })).post(BOUNCE)).status).toBe(404)
  })

  it("a guessable secret stops the server", async () => {
    await expect((await setUp({ ...ENV, POSTMARK_WEBHOOK_SECRET: SECRET.slice(1) })).post(BOUNCE)).rejects.toThrow("at least 32 characters")
  })

  it("only the exact secret gets in, and a refused report changes nothing", async () => {
    const { post, noted, logs } = await withAmy()
    const wrong = [{}, basic(""), basic(SECRET.slice(1)), basic(`${SECRET}x`), basic(SECRET.toUpperCase()), basic("x", SECRET), { authorization: `Bearer ${SECRET}` }, { authorization: "Basic !!!" }, { authorization: SECRET }]
    for (const headers of wrong) expect((await post(BOUNCE, headers as Record<string, string>)).status, JSON.stringify(headers)).toBe(401)
    expect(await noted()).toBeNull()
    expect((await post(BOUNCE, basic(SECRET, "any-name"))).status).toBe(200)
    expect(await noted()).toBe("bounce")
    expect(logs.join("\n")).not.toMatch(/amy@example\.com|550|0123456789abcdef/)
  })

  it("a stranger flooding it is slowed down and can't stop Postmark's reports, even from the same address", async () => {
    const { post, noted } = await withAmy()
    const from = { "x-forwarded-for": "6.6.6.6" }
    const codes: Array<number> = []
    for (let i = 0; i < 100; i++) codes.push((await post(BOUNCE, { ...basic(`guess${i}`), ...from })).status)
    expect(codes.filter((c) => c === 401)).toHaveLength(WEBHOOK_LIMITS.refusedPerClient)
    expect(codes.filter((c) => c === 429)).toHaveLength(100 - WEBHOOK_LIMITS.refusedPerClient)
    expect((await post(BOUNCE, { ...basic(SECRET), ...from })).status).toBe(200)
    expect(await noted()).toBe("bounce")
  })

  it("even with the secret there is a ceiling, answered with a 429 so Postmark tries again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const { post } = await setUp()
    const codes: Array<number> = []
    for (let i = 0; i < WEBHOOK_LIMITS.reports + 5; i++) codes.push((await post({ RecordType: "Delivery" })).status)
    expect(codes.filter((c) => c === 429)).toHaveLength(5)
    vi.setSystemTime(Date.now() + WEBHOOK_LIMITS.windowMs + 1)
    expect((await post({ RecordType: "Delivery" })).status).toBe(200)
  })

  it("malformed reports get a 4xx, never a 500", async () => {
    const { post, noted } = await withAmy()
    const { Email: _, ...noAddress } = BOUNCE
    const bad: Array<[unknown, number]> = [
      ["", 400], ["{", 400], ["RecordType=Bounce", 400], ["null", 422], ["[]", 422], ["7", 422], [{}, 422], [{ RecordType: 7 }, 422], [noAddress, 422],
      [{ ...BOUNCE, Email: null }, 422], [{ ...BOUNCE, Email: "not an address" }, 422], [{ ...BOUNCE, Email: `${"a".repeat(400)}@x.test` }, 422],
      [{ ...BOUNCE, Type: 1 }, 422], [{ ...BOUNCE, Inactive: "yes" }, 422], [{ RecordType: "SpamComplaint" }, 422],
      [{ ...BOUNCE, Details: "x".repeat(40_000) }, 400]
    ]
    for (const [body, status] of bad) expect((await post(body)).status, JSON.stringify(body).slice(0, 80)).toBe(status)
    expect((await post("\u0000", { ...basic(SECRET), "content-type": "text/plain" })).status).toBe(400)
    expect(await noted()).toBeNull()
  })
})

describe("what Postmark reports", () => {
  it("stops mail for bounces that are final and for complaints, not for passing trouble", async () => {
    const cases: Array<[Record<string, unknown>, string | null]> = [
      [{ ...BOUNCE, Type: "SoftBounce", Inactive: false }, null], [{ ...BOUNCE, Type: "Transient", Inactive: false }, null],
      [{ ...BOUNCE, Type: "ManuallyDeactivated", Inactive: true }, null], [{ ...BOUNCE, MessageStream: "newsletters" }, null],
      [{ RecordType: "SpamComplaint", Email: "amy@example.com", MessageStream: "newsletters" }, null], [{ RecordType: "Open", Recipient: "amy@example.com" }, null],
      [{ ...BOUNCE, Email: "someone.else@example.com" }, null],
      [{ ...BOUNCE, Type: "SoftBounce", Inactive: true }, "bounce"], [{ ...BOUNCE, Type: "BadEmailAddress", Inactive: false }, "bounce"],
      [{ RecordType: "SpamComplaint", Type: "SpamComplaint", Email: "Amy@Example.com", MessageStream: "outbound", Inactive: true, CanActivate: false }, "complaint"]
    ]
    const { post, noted } = await withAmy()
    for (const [body, expected] of cases) {
      expect((await post(body)).status).toBe(200)
      // Postmark may send the same report again.
      expect((await post(body)).status).toBe(200)
      expect(await noted(), JSON.stringify(body)).toBe(expected)
    }
  })
})
