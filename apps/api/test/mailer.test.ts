import { ConfigProvider, Effect, Logger } from "effect"
import { describe, expect, it, vi } from "vitest"
import { Mailer, POSTMARK_BLACKHOLE } from "../src/Mailer.ts"
import { EMAIL_ENV, fakePostmark, makeApp, refuse, tokenIn } from "./postmark.ts"

/** Build only the mailer, as startup does. */
const start = (env: Record<string, string>, fetch: typeof globalThis.fetch) =>
  Effect.runPromise(Effect.gen(function* () {
    return (yield* Mailer).kind
  }).pipe(
    Effect.provide(Mailer.layerFromEnvWith(fetch)),
    Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
    Effect.provide(Logger.layer([]))
  ))

describe("email settings at startup", () => {
  it("without either setting, links are logged and Postmark is never called", async () => {
    const postmark = fakePostmark()
    expect(await start({}, postmark.fetch)).toBe("log")
    expect(postmark.sent).toHaveLength(0)
  })

  it("one setting without the other stops the server", async () => {
    const postmark = fakePostmark()
    await expect(start({ POSTMARK_TOKEN: "t" }, postmark.fetch)).rejects.toThrow("MAIL_FROM is missing")
    await expect(start({ MAIL_FROM: "a@mail.test" }, postmark.fetch)).rejects.toThrow("POSTMARK_TOKEN is missing")
    await expect(start({ POSTMARK_TOKEN: "t", MAIL_FROM: "  " }, postmark.fetch)).rejects.toThrow("MAIL_FROM is missing")
    expect(postmark.sent).toHaveLength(0)
  })

  it("test-sends to Postmark's discard address with the configured sender", async () => {
    const postmark = fakePostmark()
    expect(await start(EMAIL_ENV, postmark.fetch)).toBe("email")
    expect(postmark.sent).toHaveLength(1)
    expect(postmark.sent[0]!.body).toMatchObject({ From: "Blog <hello@mail.test>", To: POSTMARK_BLACKHOLE })
  })

  it("a refused token or sender stops the server", async () => {
    for (const [status, code] of [[401, 10], [422, 300], [422, 400], [422, 401]] as const) {
      await expect(start(EMAIL_ENV, fakePostmark(refuse(status, code)).fetch)).rejects.toThrow("Check POSTMARK_TOKEN and MAIL_FROM")
    }
  })

  it("an outage, a rate limit or a pending account doesn't stop the server", async () => {
    for (const [status, code] of [[500, 101], [503, 100], [429, 0], [422, 412]] as const) {
      expect(await start(EMAIL_ENV, fakePostmark(refuse(status, code)).fetch)).toBe("email")
    }
    const offline = (async () => { throw new TypeError("fetch failed") }) as typeof globalThis.fetch
    expect(await start(EMAIL_ENV, offline)).toBe("email")
  })

  it("email without PUBLIC_URL doesn't serve", async () => {
    const { PUBLIC_URL: _, ...env } = EMAIL_ENV
    const app = makeApp(env, fakePostmark().fetch)
    await expect(app.call("/api/status")).rejects.toThrow("PUBLIC_URL must be set")
  })
})

describe("signing in by email", () => {
  it("emails a link to PUBLIC_URL that works, with tracking off and nothing about it in the answer or the log", async () => {
    const postmark = fakePostmark()
    const { call, logs } = makeApp({ ...EMAIL_ENV, DEV_TOOLS: "1" }, postmark.fetch)
    expect(await call("/api/auth/link", { email: "amy@example.com" })).toEqual({ status: 200, body: {} })
    await vi.waitFor(() => expect(postmark.mail()).toHaveLength(1))
    const { url, token, body } = postmark.mail()[0]!
    expect(url).toBe("https://api.postmarkapp.com/email")
    expect(token).toBe("server-token")
    expect(body).toMatchObject({ To: "amy@example.com", Subject: "Your PocketPress sign-in link", TrackLinks: "None", TrackOpens: false })
    const signin = tokenIn(body.TextBody)
    expect(body.TextBody).toContain(`https://pp.test/?signin=${signin}`)
    expect(body.HtmlBody).toContain(`href="https://pp.test/?signin=${signin}"`)
    expect(body.HtmlBody).not.toContain("<img")
    expect((await call("/api/auth/verify", { token: signin })).status).toBe(200)
    expect((await call("/api/status")).body).toMatchObject({ devTools: false })
    expect((await call("/api/dev/sign-in", {})).status).toBe(404)
    expect(logs.join("\n")).not.toContain(signin)
    expect(logs.join("\n")).not.toContain("signin=")
  })

  it("a password link says it sets a password", async () => {
    const postmark = fakePostmark()
    const { call } = makeApp(EMAIL_ENV, postmark.fetch)
    expect(await call("/api/auth/register", { email: "amy@example.com", password: "correct horse battery" })).toEqual({ status: 200, body: {} })
    await vi.waitFor(() => expect(postmark.mail()).toHaveLength(1))
    const { Subject, TextBody, HtmlBody } = postmark.mail()[0]!.body
    expect(Subject).toBe("Set your PocketPress password")
    expect(TextBody).toContain("&password=1")
    expect(HtmlBody).toContain("&amp;password=1")
  })

  it("a failed send gets the same answer, and is logged without the link", async () => {
    for (const answer of [refuse(422, 405), refuse(500, 101), () => { throw new TypeError("fetch failed") }]) {
      const postmark = fakePostmark((to) => (to === POSTMARK_BLACKHOLE ? Response.json({ ErrorCode: 0 }) : answer()))
      const { call, logs } = makeApp(EMAIL_ENV, postmark.fetch)
      expect(await call("/api/auth/link", { email: "amy@example.com" })).toEqual({ status: 200, body: {} })
      await vi.waitFor(() => expect(logs.filter((l) => l.includes("Sending a sign-in email failed"))).toHaveLength(1))
      expect(logs.join("\n")).toContain("1 failed in the last hour")
      expect(logs.join("\n")).not.toContain(tokenIn(postmark.mail()[0]!.body.TextBody))
      expect(logs.join("\n")).not.toContain("signin=")
    }
  })

  it("answers without waiting for Postmark", async () => {
    const hanging = (async (_url: string, init: RequestInit) => {
      if (String(init.body).includes(POSTMARK_BLACKHOLE)) return Response.json({ ErrorCode: 0 })
      return new Promise<Response>(() => {})
    }) as typeof globalThis.fetch
    const { call } = makeApp(EMAIL_ENV, hanging)
    expect(await call("/api/auth/link", { email: "amy@example.com" })).toEqual({ status: 200, body: {} })
  })
})
