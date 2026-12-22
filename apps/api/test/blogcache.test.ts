import { ConfigProvider, Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { afterEach, describe, expect, it } from "vitest"
import { BlogAddress, BlogRoutes, PAGE_SIZE } from "../src/blog.ts"
import { BlogCache } from "../src/BlogCache.ts"
import { ApiRoutes } from "../src/handlers.ts"
import { Mailer } from "../src/Mailer.ts"
import { stores } from "./layers.ts"

const apps: Array<{ dispose: () => Promise<void> }> = []
afterEach(async () => { await Promise.all(apps.splice(0).map((a) => a.dispose())) })

const makeApp = (env: Record<string, string> = {}) => {
  const config = ConfigProvider.layer(ConfigProvider.fromEnv({ env: { ADMIN_EMAILS: "boss@example.com", ...env } }))
  const app = HttpRouter.toWebHandler(
    Layer.mergeAll(ApiRoutes, BlogRoutes).pipe(Layer.provide([
      stores.pipe(Layer.provide(config)), BlogAddress.layer.pipe(Layer.provide(config)), Mailer.layerLog, HttpServer.layerServices, config
    ])),
    { disableLogger: true }
  ) as unknown as { handler: (r: Request) => Promise<Response>; dispose: () => Promise<void> }
  apps.push(app)
  const call = (method: string, path: string, o: { body?: unknown; cookie?: string; headers?: Record<string, string> } = {}) =>
    app.handler(new Request(`http://pp.test${path}`, {
      method,
      headers: { ...(o.body === undefined ? {} : { "content-type": "application/json" }), ...(o.cookie ? { cookie: o.cookie } : {}), ...o.headers },
      ...(o.body === undefined ? {} : { body: JSON.stringify(o.body) })
    }))
  const signIn = async (email: string) => {
    const { devLink } = (await (await call("POST", "/api/auth/link", { body: { email } })).json()) as { devLink: string }
    const res = await call("POST", "/api/auth/verify", { body: { token: new URL(devLink).searchParams.get("signin") } })
    return res.headers.get("set-cookie")!.split(";")[0]!
  }
  return { call, signIn }
}

const t = "2026-01-01T00:00:00.000Z"
const block = (id: string, text: string) => ({ id, type: "paragraph", rev: 0, activeId: `${id}_v`, variants: [{ id: `${id}_v`, content: [{ text }], source: "human", createdAt: t }] })

/** A writer with a blog and `n` published posts ("Post 0" ... newest last published). */
const blogWith = async (n: number, tags: Array<string> = ["tea"]) => {
  // Amy is an admin here so the new-account publishing limit (spam.test.ts) stays out of the way.
  const app = makeApp({ WRITES_PER_MINUTE: "1000000", PUBLISHES_PER_MINUTE: "1000000", READS_PER_MINUTE: "1000000", ADMIN_EMAILS: "boss@example.com,amy@example.com" })
  const cookie = await app.signIn("amy@example.com")
  await app.call("PUT", "/api/blog", { cookie, body: { handle: "amy", title: "Slow Notes", description: "d", themeId: "paper" } })
  const publish = async (i: number, title = `Post ${i}`) => {
    const s = await app.call("POST", `/api/posts/p${i}/sync`, { cookie, body: { title, tags, order: ["b"], ops: [{ opId: `o${i}`, blockId: "b", baseRev: 0, block: block("b", `Body of ${title}`) }] } })
    const { post } = (await s.json()) as { post: { version: number } }
    expect((await app.call("POST", `/api/posts/p${i}/publish`, { cookie, body: { expectedVersion: post.version, themeId: null } })).status).toBe(200)
  }
  for (let i = 0; i < n; i++) await publish(i)
  return { ...app, cookie, publish }
}
const text = async (r: Response) => await r.text()

describe("blog page cache keeps pages correct", () => {
  it("shows publish, unpublish and takedown straight away, even right after a page was cached", async () => {
    const app = await blogWith(1)
    expect(await text(await app.call("GET", "/@amy"))).toContain("Post 0")
    expect((await app.call("GET", "/@amy/post-0")).status).toBe(200)
    await app.publish(1)
    expect(await text(await app.call("GET", "/@amy"))).toContain("Post 1")
    expect((await app.call("DELETE", "/api/posts/p0/publish", { cookie: app.cookie })).status).toBeLessThan(300)
    expect((await app.call("GET", "/@amy/post-0")).status).toBe(404)
    expect(await text(await app.call("GET", "/@amy"))).not.toContain("Post 0")
    expect(await text(await app.call("GET", "/@amy/tags/tea"))).not.toContain("Post 0")
    const boss = await app.signIn("boss@example.com")
    expect((await app.call("GET", "/@amy/feed.xml")).status).toBe(200)
    expect((await app.call("PUT", "/api/admin/blogs/amy/takedown", { cookie: boss, body: { takenDown: true } })).status).toBe(204)
    for (const p of ["/@amy", "/@amy/post-1", "/@amy/feed.xml", "/@amy/sitemap.xml", "/@amy/tags/tea"]) expect((await app.call("GET", p)).status, p).toBe(410)
    expect((await app.call("PUT", "/api/admin/blogs/amy/takedown", { cookie: boss, body: { takenDown: false } })).status).toBe(204)
    expect((await app.call("GET", "/@amy/post-1")).status).toBe(200)
  })

  it("shows a republished edit, a new title and a moved address at once", async () => {
    const app = await blogWith(1)
    expect(await text(await app.call("GET", "/@amy/post-0"))).toContain("Body of Post 0")
    const s = await app.call("POST", "/api/posts/p0/sync", { cookie: app.cookie, body: { order: ["b"], ops: [{ opId: "e1", blockId: "b", baseRev: 1, block: { ...block("b", "Edited body"), rev: 1 } }] } })
    const { post } = (await s.json()) as { post: { version: number } }
    // Not republished yet: readers still see the published text.
    expect(await text(await app.call("GET", "/@amy/post-0"))).toContain("Body of Post 0")
    await app.call("POST", "/api/posts/p0/publish", { cookie: app.cookie, body: { expectedVersion: post.version, themeId: null } })
    expect(await text(await app.call("GET", "/@amy/post-0"))).toContain("Edited body")
    await app.call("PUT", "/api/blog", { cookie: app.cookie, body: { handle: "amy2", title: "Renamed", description: "d", themeId: "paper" } })
    expect((await app.call("GET", "/@amy")).status).toBe(404)
    expect(await text(await app.call("GET", "/@amy2"))).toContain("Renamed")
  })

  it("keeps ETag revalidation working, and honours a changed page", async () => {
    const app = await blogWith(1)
    const first = await app.call("GET", "/@amy")
    const etag = first.headers.get("etag")!
    expect(first.headers.get("cache-control")).toContain("s-maxage=60")
    expect((await app.call("GET", "/@amy?x=1", { headers: { "if-none-match": etag } })).status).toBe(304)
    expect((await app.call("GET", "/@amy", { headers: { "if-none-match": `W/"other", ${etag}` } })).status).toBe(304)
    expect((await app.call("GET", "/@amy", { headers: { "if-none-match": "W/\"nope\"" } })).status).toBe(200)
    await app.publish(5)
    expect((await app.call("GET", "/@amy", { headers: { "if-none-match": etag } })).status).toBe(200)
  })
})

describe("what one public page can include", () => {
  it("paginates the home page and tag pages past PAGE_SIZE, and the feed keeps the latest 20", async () => {
    const app = await blogWith(PAGE_SIZE + 5)
    const home = await text(await app.call("GET", "/@amy"))
    expect(home.match(/class="post-link"/g)!.length).toBe(PAGE_SIZE)
    expect(home).toContain("/page/2")
    expect(home).toContain(`Post ${PAGE_SIZE + 4}`)
    const two = await app.call("GET", "/@amy/page/2")
    expect(two.status).toBe(200)
    expect((await text(two)).match(/class="post-link"/g)!.length).toBe(5)
    expect((await app.call("GET", "/@amy/page/3")).status).toBe(404)
    expect((await app.call("GET", "/@amy/page/1")).status).toBe(404)
    expect((await app.call("GET", "/@amy/page/x")).status).toBe(404)
    expect((await text(await app.call("GET", "/@amy/tags/tea/page/2"))).match(/class="post-link"/g)!.length).toBe(5)
    expect((await text(await app.call("GET", "/@amy/feed.xml"))).match(/<item>/g)!.length).toBe(20)
    expect((await text(await app.call("GET", "/@amy/sitemap.xml"))).match(/<loc>/g)!.length).toBe(PAGE_SIZE + 5 + 1)
  }, 20_000)

  it("answers made-up addresses cheaply and the same way whatever the spelling", async () => {
    const app = await blogWith(2, ["Slow Mornings"])
    const odd = ["/@amy/nope", "/@amy/tags/nope", `/@amy/${"a".repeat(5000)}`, "/@amy/%00x", "/@amy/..%2f..%2fetc", "/@amy/%E0%A4%A", "/@amy/a/b/c/d", "/@amy/POST-0", "/@amy/series/none", "/@nobody"]
    for (const p of odd) expect((await app.call("GET", p)).status, p).toBe(404)
    for (const p of ["/@amy/tags/slow-mornings", "/@amy/tags/SLOW%20Mornings", "/@amy/tags/Slow-Mornings/"]) expect((await app.call("GET", p)).status, p).toBe(200)
  })
})

describe("BlogCache", () => {
  const run = <A>(e: Effect.Effect<A>) => Effect.runPromise(e)

  it("renders once for any number of concurrent identical requests", async () => {
    const cache = new BlogCache({ maxBytes: 1_000_000, ttlMs: 5000 })
    let renders = 0
    const make = Effect.promise(async () => { renders++; await new Promise((r) => setTimeout(r, 20)); return "page" })
    const all = await Promise.all(Array.from({ length: 50 }, () => run(cache.through("k", 1, make, () => 10))))
    expect(all.every((v) => v === "page")).toBe(true)
    expect(renders).toBe(1)
    await run(cache.through("k", 1, make, () => 10))
    expect(renders).toBe(1)
    await run(cache.through("k", 2, make, () => 10)) // the blog changed
    expect(renders).toBe(2)
  })

  it("stays under its byte budget, refuses giants and expires entries", async () => {
    const cache = new BlogCache({ maxBytes: 10_000, ttlMs: 30 })
    for (let i = 0; i < 100; i++) await run(cache.through(`k${i}`, 1, Effect.succeed("x"), () => 1000))
    expect(cache.bytes).toBeLessThanOrEqual(10_000)
    let renders = 0
    const giant = Effect.sync(() => { renders++; return "g" })
    await run(cache.through("giant", 1, giant, () => 9_000))
    await run(cache.through("giant", 1, giant, () => 9_000))
    expect(renders).toBe(2)
    let n = 0
    const small = Effect.sync(() => ++n)
    await run(cache.through("s", 1, small, () => 10))
    await new Promise((r) => setTimeout(r, 50))
    expect(await run(cache.through("s", 1, small, () => 10))).toBe(2)
  })

  it("a flood of made-up addresses can't push real pages out", async () => {
    const cache = new BlogCache({ maxBytes: 100_000, ttlMs: 5000 })
    await run(cache.through("real", 1, Effect.succeed("page"), () => 1000))
    for (let i = 0; i < 20_000; i++) await run(cache.through(`i:fake${i}`, 1, Effect.succeed(null), () => 100, (v) => v === null))
    let renders = 0
    await run(cache.through("real", 1, Effect.sync(() => { renders++; return "page" }), () => 1000))
    expect(renders).toBe(0)
  })
})
