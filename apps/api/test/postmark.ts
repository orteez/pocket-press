import { ConfigProvider, Layer, Logger } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { afterEach, expect, vi } from "vitest"
import type { Accounts } from "../src/Accounts.ts"
import { BlogAddress } from "../src/blog.ts"
import { ApiRoutes } from "../src/handlers.ts"
import { Mailer, POSTMARK_BLACKHOLE } from "../src/Mailer.ts"
import { PostmarkWebhookRoutes } from "../src/postmarkWebhook.ts"
import { stores } from "./layers.ts"

/** Nothing here reaches the network: every mailer gets a fake fetch standing in for Postmark. */
const apps: Array<{ dispose: () => Promise<void> }> = []
afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.dispose()))
})

interface Sent {
  url: string
  token: string | null
  body: Record<string, unknown> & { From: string; To: string; TextBody: string; HtmlBody: string; Subject: string }
}

/** `answer` is what the fake Postmark says to each message; throwing is a network failure. */
export const fakePostmark = (answer: (to: string) => Response = () => Response.json({ ErrorCode: 0, Message: "OK" })) => {
  const sent: Array<Sent> = []
  const reactivated: Array<string> = []
  const fetch = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Sent["body"]
    if (url.endsWith("/suppressions/delete")) {
      const { EmailAddress } = (body as unknown as { Suppressions: [{ EmailAddress: string }] }).Suppressions[0]
      reactivated.push(EmailAddress)
      return Response.json({ Suppressions: [{ EmailAddress, Status: "Deleted", Message: null }] })
    }
    sent.push({ url, token: new Headers(init.headers).get("x-postmark-server-token"), body })
    return answer(body.To)
  }) as typeof globalThis.fetch
  /** Mail to people: checks of the service are left out. */
  const mail = () => sent.filter((s) => s.body.To !== POSTMARK_BLACKHOLE)
  return { fetch, sent, mail, reactivated }
}
export const refuse = (status: number, code: number) => () => Response.json({ ErrorCode: code, Message: "no" }, { status })

export const EMAIL_ENV = { POSTMARK_TOKEN: "server-token", MAIL_FROM: "Blog <hello@mail.test>", PUBLIC_URL: "https://pp.test" }

export const makeApp = (env: Record<string, string>, fetch: typeof globalThis.fetch, accounts?: Layer.Layer<Accounts>) => {
  const logs: Array<string> = []
  const capture = Logger.layer([Logger.make(({ message }) => void logs.push(String(message)))])
  const config = ConfigProvider.layer(ConfigProvider.fromEnv({ env }))
  const all = stores.pipe(Layer.provide(config))
  const app = HttpRouter.toWebHandler(
    Layer.mergeAll(ApiRoutes, PostmarkWebhookRoutes).pipe(
      Layer.provide([accounts ? Layer.merge(all, accounts) : all, BlogAddress.layer, Mailer.layerFromEnvWith(fetch).pipe(Layer.provide(config)), HttpServer.layerServices, config]),
      Layer.provide(capture)
    ),
    { disableLogger: true }
  ) as { handler: (r: Request) => Promise<Response>; dispose: () => Promise<void> }
  apps.push(app)
  const call = async (path: string, body?: unknown, headers: Record<string, string> = {}, method = body === undefined ? "GET" : "POST") => {
    const res = await app.handler(new Request(`http://pp.test${path}`, {
      method,
      headers: { ...(body === undefined ? {} : { "content-type": "application/json", host: "evil.example" }), ...headers },
      ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) })
    }))
    const text = await res.text()
    const answer: { status: number; body: Record<string, any>; cookie?: string } = { status: res.status, body: (text ? JSON.parse(text) : undefined) as Record<string, any> }
    const cookie = res.headers.get("set-cookie")?.split(";")[0]
    return cookie === undefined ? answer : { ...answer, cookie }
  }
  return { call, logs }
}

export const tokenIn = (text: string) => new URL(/https:\/\/\S+/.exec(text)![0]).searchParams.get("signin")!

/** Sign in with the newest link mailed to this address. Returns the session cookie. */
export const signInAs = async ({ call }: ReturnType<typeof makeApp>, postmark: ReturnType<typeof fakePostmark>, email: string) => {
  const mine = () => postmark.mail().filter((m) => m.body.To === email && m.body.TextBody.includes("signin="))
  const before = mine().length
  await call("/api/auth/link", { email })
  await vi.waitFor(() => expect(mine()).toHaveLength(before + 1))
  return (await call("/api/auth/verify", { token: tokenIn(mine().at(-1)!.body.TextBody) })).cookie!
}

/** Long enough for mail that shouldn't be sent to have been: everything before it in the queue is done. */
export const settle = () => new Promise((resolve) => setTimeout(resolve, 50))
