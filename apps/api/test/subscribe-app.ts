import { ConfigProvider, Layer, Logger } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { afterEach, expect, vi } from "vitest"
import { BlogAddress, BlogRoutes } from "../src/blog.ts"
import { ApiRoutes } from "../src/handlers.ts"
import { LegalRoutes } from "../src/legal.ts"
import { Mailer } from "../src/Mailer.ts"
import { PostmarkWebhookRoutes } from "../src/postmarkWebhook.ts"
import { SubscribeRoutes } from "../src/subscribe.ts"
import { stores } from "./layers.ts"
import { EMAIL_ENV, fakePostmark, tokenIn } from "./postmark.ts"

/** API, blog pages and the subscription pages in-process, with a fake Postmark. */
const apps: Array<{ dispose: () => Promise<void> }> = []
afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.dispose()))
})

export const makeApp = (env: Record<string, string> = {}) => {
  const postmark = fakePostmark()
  const logs: Array<string> = []
  const capture = Logger.layer([Logger.make(({ message }) => void logs.push(String(message)))])
  const config = ConfigProvider.layer(ConfigProvider.fromEnv({ env: { ...EMAIL_ENV, TRUSTED_PROXY_HOPS: "1", ...env } }))
  const app = HttpRouter.toWebHandler(
    Layer.mergeAll(ApiRoutes, BlogRoutes, SubscribeRoutes, LegalRoutes, PostmarkWebhookRoutes).pipe(
      Layer.provide([stores.pipe(Layer.provide(config)), BlogAddress.layer.pipe(Layer.provide(config)), Mailer.layerFromEnvWith(postmark.fetch).pipe(Layer.provide(config)), HttpServer.layerServices, config]),
      Layer.provide(capture)
    ),
    { disableLogger: true }
  ) as unknown as { handler: (r: Request) => Promise<Response>; dispose: () => Promise<void> }
  apps.push(app)

  const send = async (method: string, url: string, init: { body?: string; type?: string; headers?: Record<string, string> } = {}) => {
    const res = await app.handler(new Request(url, {
      method,
      headers: { ...(init.type ? { "content-type": init.type } : {}), ...init.headers },
      ...(init.body === undefined ? {} : { body: init.body })
    }))
    return { status: res.status, headers: res.headers, text: await res.text() }
  }
  const get = (path: string, host = "pp.test") => send("GET", `https://${host}${path}`)
  /** A plain HTML form post, as a browser makes it. */
  const post = (path: string, fields: Record<string, string> = {}, o: { host?: string; ip?: string; origin?: string | null } = {}) => {
    const host = o.host ?? "pp.test"
    return send("POST", `https://${host}${path}`, {
      body: new URLSearchParams(fields).toString(), type: "application/x-www-form-urlencoded",
      headers: { "x-forwarded-for": o.ip ?? "1.1.1.1", ...(o.origin === null ? {} : { origin: o.origin ?? `https://${host}` }) }
    })
  }
  const api = async <T = any>(method: string, path: string, cookie: string, body?: unknown) => {
    const res = await send(method, `https://pp.test/api${path}`, {
      headers: { cookie }, ...(body === undefined ? {} : { body: JSON.stringify(body), type: "application/json" })
    })
    return { status: res.status, body: (res.text ? JSON.parse(res.text) : undefined) as T }
  }

  const signIn = async (email: string) => {
    const mine = () => postmark.mail().filter((m) => m.body.To === email && m.body.TextBody.includes("signin="))
    const before = mine().length
    await send("POST", "https://pp.test/api/auth/link", { body: JSON.stringify({ email }), type: "application/json" })
    await vi.waitFor(() => expect(mine()).toHaveLength(before + 1))
    const res = await send("POST", "https://pp.test/api/auth/verify", { body: JSON.stringify({ token: tokenIn(mine().at(-1)!.body.TextBody) }), type: "application/json" })
    return res.headers.get("set-cookie")!.split(";")[0]!
  }
  /** A signed-in writer with a blog. */
  const writer = async (handle = "amy", title = "Slow Notes") => {
    const cookie = await signIn(`${handle}@example.com`)
    expect((await api("PUT", "/blog", cookie, { handle, title, description: "", themeId: "paper" })).status).toBe(200)
    return cookie
  }
  const publish = async (cookie: string) => {
    const t = "2026-01-01T00:00:00.000Z"
    const sync = await api("POST", "/posts/p1/sync", cookie, {
      title: "Kettle time", order: ["b1"],
      ops: [{ opId: "o1", blockId: "b1", baseRev: 0, block: { id: "b1", type: "paragraph", rev: 0, activeId: "v", variants: [{ id: "v", content: [{ text: "Words" }], source: "human", createdAt: t }] } }]
    })
    expect((await api("POST", "/posts/p1/publish", cookie, { expectedVersion: sync.body.post.version, themeId: null })).status).toBe(200)
  }

  /** The confirmation emails sent to this address, oldest first. */
  const confirmations = (email: string) => postmark.mail().filter((m) => m.body.To === email && m.body.Subject === "Confirm your subscription")
  const linksTo = async (email: string, count = 1) => {
    await vi.waitFor(() => expect(confirmations(email)).toHaveLength(count))
    const body = confirmations(email).at(-1)!.body.TextBody
    const [, confirm, unsubscribe] = body.match(/https:\/\/pp\.test(\/subscribe\/confirm\S+)[\s\S]*https:\/\/pp\.test(\/unsubscribe\S+)/)!
    return { confirm: confirm!, unsubscribe: unsubscribe!, body, message: confirmations(email).at(-1)!.body }
  }
  return { send, get, post, api, signIn, writer, publish, confirmations, linksTo, postmark, logs }
}
