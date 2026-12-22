import type { AccountExport, ReaderCounts } from "@pocketpress/schema"
import { ConfigProvider, Context, Effect, Exit, Layer, Scope } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { afterEach, describe, expect, it } from "vitest"
import { BlogAddress, BlogRoutes } from "../src/blog.ts"
import { ApiRoutes } from "../src/handlers.ts"
import { Mailer } from "../src/Mailer.ts"
import { dayOf, firstDay, looksLikeBot, MAX_PENDING_VIEWS, sourceOf, ViewCounter, ViewStore, type ViewRow } from "../src/Views.ts"
import { stores } from "./layers.ts"

const PHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"

const apps: Array<{ dispose: () => Promise<void> }> = []
afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.dispose()))
})

const t = "2026-01-01T00:00:00.000Z"

/** A writer with a blog at /@amy and one published post, "Kettle time". */
const setUp = async () => {
  const config = ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))
  const app = HttpRouter.toWebHandler(
    Layer.mergeAll(ApiRoutes, BlogRoutes).pipe(Layer.provide([
      stores.pipe(Layer.provide(config)), BlogAddress.layer.pipe(Layer.provide(config)), Mailer.layerLog, HttpServer.layerServices, config
    ])),
    { disableLogger: !process.env.DEBUG_API }
  ) as unknown as { handler: (r: Request) => Promise<Response>; dispose: () => Promise<void> }
  apps.push(app)
  const call = (method: string, path: string, opts: { body?: unknown; cookie?: string; headers?: Record<string, string> } = {}) =>
    app.handler(new Request(`http://pp.test${path}`, {
      method,
      headers: { ...(opts.body === undefined ? {} : { "content-type": "application/json" }), ...(opts.cookie ? { cookie: opts.cookie } : {}), ...opts.headers },
      ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) })
    }))
  const { devLink } = (await (await call("POST", "/api/auth/link", { body: { email: "amy@example.com" } })).json()) as { devLink: string }
  const verified = await call("POST", "/api/auth/verify", { body: { token: new URL(devLink).searchParams.get("signin") } })
  const cookie = verified.headers.get("set-cookie")!.split(";")[0]!
  await call("PUT", "/api/blog", { cookie, body: { handle: "amy", title: "Slow Notes", description: "", themeId: "paper" } })
  const sync = await call("POST", "/api/posts/p1/sync", {
    cookie,
    body: {
      title: "Kettle time", order: ["b1"],
      ops: [{ opId: "o1", blockId: "b1", baseRev: 0, block: { id: "b1", type: "paragraph", rev: 0, activeId: "v", variants: [{ id: "v", content: [{ text: "Words" }], source: "human", createdAt: t }] } }]
    }
  })
  const { post } = (await sync.json()) as { post: { version: number } }
  expect((await call("POST", "/api/posts/p1/publish", { cookie, body: { expectedVersion: post.version, themeId: null } })).status).toBe(200)
  const visit = (headers: Record<string, string> = {}, path = "/@amy/kettle-time", method = "GET") =>
    call(method, path, { headers: { "user-agent": PHONE, ...headers } })
  const counts = async () => (await (await call("GET", "/api/stats", { cookie })).json()) as ReaderCounts
  return { call, cookie, visit, counts }
}

describe("reader counts", () => {
  it("count a reader opening a post, with the name of the site they came from and nothing else", async () => {
    const app = await setUp()
    expect((await app.visit({ referer: "https://www.News.Example/story?user=sam#top" })).status).toBe(200)
    await app.visit({ referer: "https://news.example/other" })
    await app.visit()
    const counts = await app.counts()
    expect(counts).toEqual({
      since: firstDay(30),
      total: 3,
      sources: [{ source: "news.example", views: 2 }, { source: "", views: 1 }],
      posts: [{
        postId: "p1", title: "Kettle time", views: 3,
        days: [{ day: dayOf(Date.now()), views: 3 }],
        sources: [{ source: "news.example", views: 2 }, { source: "", views: 1 }]
      }]
    })
  })

  it("count a returning browser's revalidation, and add nothing to the page", async () => {
    const app = await setUp()
    const first = await app.visit()
    const again = await app.visit({ "if-none-match": first.headers.get("etag")! })
    expect(again.status).toBe(304)
    expect(first.headers.get("set-cookie")).toBeNull()
    expect(await first.text()).not.toContain("<script")
    expect((await app.counts()).total).toBe(2)
  })

  it("leave out bots, prefetches, HEAD requests, list pages, the feed and missing pages", async () => {
    const app = await setUp()
    await app.visit({ "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" })
    await app.visit({ "user-agent": "curl/8.5.0" })
    await app.visit({ "sec-purpose": "prefetch;prerender" })
    await app.visit({}, "/@amy/kettle-time", "HEAD")
    for (const path of ["/@amy", "/@amy/feed.xml", "/@amy/sitemap.xml", "/@amy/robots.txt"]) expect((await app.visit({}, path)).status).toBe(200)
    expect((await app.visit({}, "/@amy/nothing-here")).status).toBe(404)
    expect((await app.counts()).total).toBe(0)
  })

  it("are only for the writer who is signed in", async () => {
    const app = await setUp()
    await app.visit()
    expect((await app.call("GET", "/api/stats")).status).toBe(401)
    const { devLink } = (await (await app.call("POST", "/api/auth/link", { body: { email: "ben@example.com" } })).json()) as { devLink: string }
    const ben = (await app.call("POST", "/api/auth/verify", { body: { token: new URL(devLink).searchParams.get("signin") } })).headers.get("set-cookie")!.split(";")[0]!
    expect(((await (await app.call("GET", "/api/stats", { cookie: ben })).json()) as ReaderCounts).total).toBe(0)
  })

  it("are in the data download, and go when the post does", async () => {
    const app = await setUp()
    await app.visit({ referer: "https://news.example/" })
    const data = (await (await app.call("GET", "/api/account/export", { cookie: app.cookie })).json()) as AccountExport
    expect(data.readerCounts).toEqual([{ postId: "p1", day: dayOf(Date.now()), source: "news.example", views: 1 }])
    expect((await app.call("DELETE", "/api/posts/p1", { cookie: app.cookie })).status).toBe(204)
    expect((await app.counts()).total).toBe(0)
  })

  it("go when the account does", async () => {
    const app = await setUp()
    await app.visit()
    expect((await app.call("POST", "/api/account/delete", { cookie: app.cookie, body: { confirm: "amy@example.com" } })).status).toBe(204)
    const { devLink } = (await (await app.call("POST", "/api/auth/link", { body: { email: "amy@example.com" } })).json()) as { devLink: string }
    const cookie = (await app.call("POST", "/api/auth/verify", { body: { token: new URL(devLink).searchParams.get("signin") } })).headers.get("set-cookie")!.split(";")[0]!
    expect(((await (await app.call("GET", "/api/stats", { cookie })).json()) as ReaderCounts).total).toBe(0)
  })
})

describe("what a view's headers may say", () => {
  it("is only ever a public site's name", () => {
    expect(sourceOf("https://www.news.example:8443/a/b?q=secret", "amy.pp.blog")).toBe("news.example")
    expect(sourceOf("https://amy.pp.blog/earlier-post", "amy.pp.blog")).toBe("")
    for (const referer of [undefined, "", "not a url", "android-app://com.example.app", "http://203.0.113.9/x", "http://[2001:db8::1]/", "http://localhost/", "http://nas.local/", `https://${"a".repeat(120)}.example/`]) {
      expect(sourceOf(referer, "amy.pp.blog")).toBe("")
    }
    expect(sourceOf("https://go.grabify.link/abc", "amy.pp.blog")).toBe("other")
    expect(sourceOf("https://<script>.example/", "amy.pp.blog")).toBe("")
  })

  it("tells browsers from obvious bots", () => {
    expect(looksLikeBot(PHONE)).toBe(false)
    expect(looksLikeBot("Mozilla/5.0 (Linux; Android 11; CUBOT KINGKONG) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36")).toBe(false)
    for (const agent of [undefined, "", "python-requests/2.31", "Feedly/1.0", "WhatsApp/2.23", "Mozilla/5.0 (compatible; bingbot/2.0)", "Mozilla/5.0 AppleWebKit HeadlessChrome/120", "Mozilla/5.0 (compatible; AhrefsBot/7.0)", "facebookexternalhit/1.1"]) {
      expect(looksLikeBot(agent)).toBe(true)
    }
  })
})

/** The counter and its store by themselves, on whichever backend the tests run against. */
const counterAndStore = async () => {
  const scope = Effect.runSync(Scope.make())
  const context = await Effect.runPromise(Layer.buildWithScope(stores.pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })))), scope))
  const close = () => Effect.runPromise(Scope.close(scope, Exit.void))
  return { counter: Context.get(context, ViewCounter), store: Context.get(context, ViewStore), close }
}
const row = (over: Partial<ViewRow> = {}): ViewRow => ({ userId: "u1", postId: "p1", day: "2026-12-20", source: "a.example", views: 1, ...over })
const bySource = (rows: ReadonlyArray<ViewRow>) => Object.fromEntries(rows.map((r) => [r.source, r.views]))

describe("the view store", () => {
  it("adds to the totals, and keeps 20 named sites a post a day however they arrive", async () => {
    const { store, close } = await counterAndStore()
    await Effect.runPromise(store.add(Array.from({ length: 19 }, (_, i) => row({ source: `site${i}.example` }))))
    await Effect.runPromise(store.add([row({ source: "site0.example", views: 4 }), row({ source: "last.example" }), row({ source: "late.example" }), row({ source: "later.example", views: 2 }), row({ source: "" })]))
    const sources = bySource(await Effect.runPromise(store.list("u1", "2026-12-01")))
    expect(Object.keys(sources)).toHaveLength(22) // 20 names, "other" and no source
    expect(sources["site0.example"]).toBe(5)
    expect(sources["last.example"]).toBe(1)
    expect(sources["other"]).toBe(3)
    expect(sources[""]).toBe(1)
    await close()
  })

  it("lists one writer's totals from a day on, and forgets a post, an account and old days", async () => {
    const { store, close } = await counterAndStore()
    const list = async (userId: string, since = "2000-01-01") => (await Effect.runPromise(store.list(userId, since))).map((r) => `${r.postId} ${r.day} ${r.views}`).sort()
    await Effect.runPromise(store.add([row(), row({ day: "2026-09-01" }), row({ postId: "p2" }), row({ userId: "u2", postId: "p9", views: 7 })]))
    expect(await list("u1", "2026-12-20")).toEqual(["p1 2026-12-20 1", "p2 2026-12-20 1"])
    await Effect.runPromise(store.prune("2026-12-01"))
    expect(await list("u1")).toEqual(["p1 2026-12-20 1", "p2 2026-12-20 1"])
    await Effect.runPromise(store.forgetPost("u2", "p1")) // not theirs
    expect(await list("u1")).toEqual(["p1 2026-12-20 1", "p2 2026-12-20 1"])
    await Effect.runPromise(store.forgetPost("u1", "p1"))
    expect(await list("u1")).toEqual(["p2 2026-12-20 1"])
    await Effect.runPromise(store.purge("u1"))
    expect(await list("u1")).toEqual([])
    expect(await list("u2")).toEqual(["p9 2026-12-20 7"])
    await close()
  })
})

describe("the view counter", () => {
  it("writes nothing per view: a flood is one total, written later", async () => {
    const { counter, store, close } = await counterAndStore()
    const stored = async () => Effect.runPromise(store.list("u1", "2000-01-01"))
    for (let i = 0; i < 500; i++) Effect.runSync(counter.record("u1", "p1", ""))
    expect(await stored()).toEqual([])
    expect((await Effect.runPromise(counter.read("u1", "2000-01-01"))).map((r) => r.views)).toEqual([500])
    await Effect.runPromise(counter.flush)
    expect((await stored()).map((r) => r.views)).toEqual([500])
    // Read again: stored once, not counted twice.
    expect((await Effect.runPromise(counter.read("u1", "2000-01-01"))).map((r) => r.views)).toEqual([500])
    await close()
  })

  it("holds a bounded number of totals waiting to be written", async () => {
    const { counter, close } = await counterAndStore()
    for (let i = 0; i < MAX_PENDING_VIEWS + 50; i++) Effect.runSync(counter.record("u1", `p${i}`, ""))
    Effect.runSync(counter.record("u1", "p0", "")) // one already waiting still counts
    const rows = await Effect.runPromise(counter.read("u1", "2000-01-01"))
    expect(rows).toHaveLength(MAX_PENDING_VIEWS)
    expect(rows.find((r) => r.postId === "p0")!.views).toBe(2)
    await Effect.runPromise(counter.purge("u1"))
    await close()
  })

  it("forgets what was waiting for a deleted post, and a view still in flight", async () => {
    const { counter, store, close } = await counterAndStore()
    Effect.runSync(counter.record("u1", "p1", ""))
    await Effect.runPromise(counter.forgetPost("u1", "p1"))
    Effect.runSync(counter.record("u1", "p1", ""))
    await Effect.runPromise(counter.flush)
    expect(await Effect.runPromise(store.list("u1", "2000-01-01"))).toEqual([])
    await close()
  })

  it("writes what's waiting when the server stops", async () => {
    const written: Array<ViewRow> = []
    const spy = Layer.succeed(ViewStore, ViewStore.of({
      add: (rows) => Effect.sync(() => void written.push(...rows)),
      list: () => Effect.succeed([]), forgetPost: () => Effect.void, purge: () => Effect.void, prune: () => Effect.void
    }))
    await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      const context = yield* Layer.build(ViewCounter.layer.pipe(Layer.provide(spy)))
      yield* Context.get(context, ViewCounter).record("u1", "p1", "")
    })))
    expect(written.map((r) => r.views)).toEqual([1])
  })
})
