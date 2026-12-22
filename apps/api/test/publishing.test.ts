import { readableAccent } from "@pocketpress/renderer"
import { ConfigProvider, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { createHash } from "node:crypto"
import { afterEach, describe, expect, it } from "vitest"
import { BlogAddress, BlogRoutes, parseBlogDomain } from "../src/blog.ts"
import { ApiRoutes } from "../src/handlers.ts"
import { stores } from "./layers.ts"
import { Mailer } from "../src/Mailer.ts"

/** API and public blog routes in-process, against fresh in-memory stores. */
const apps: Array<{ dispose: () => Promise<void> }> = []
afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.dispose()))
})

const makeApp = (env: Record<string, string> = {}) => {
  const config = ConfigProvider.layer(ConfigProvider.fromEnv({ env }))
  const app = HttpRouter.toWebHandler(
    Layer.mergeAll(ApiRoutes, BlogRoutes).pipe(Layer.provide([
      stores.pipe(Layer.provide(config)), BlogAddress.layer.pipe(Layer.provide(config)),
      Mailer.layerLog, HttpServer.layerServices, config
    ])),
    { disableLogger: !process.env.DEBUG_API }
  ) as unknown as { handler: (r: Request) => Promise<Response>; dispose: () => Promise<void> }
  apps.push(app)
  // The app's own address: any other host is turned away once PUBLIC_URL is set.
  const own = env.PUBLIC_URL ? new URL(env.PUBLIC_URL).host : "pp.test"
  const call = (method: string, path: string, opts: { body?: unknown; cookie?: string; headers?: Record<string, string>; host?: string } = {}) =>
    app.handler(new Request(`http://${opts.host ?? own}${path}`, {
      method,
      headers: {
        ...(opts.body === undefined ? {} : { "content-type": "application/json" }),
        ...(opts.cookie ? { cookie: opts.cookie } : {}),
        ...opts.headers
      },
      ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) })
    }))
  const signIn = async (email: string) => {
    const { devLink } = (await (await call("POST", "/api/auth/link", { body: { email } })).json()) as { devLink: string }
    const res = await call("POST", "/api/auth/verify", { body: { token: new URL(devLink).searchParams.get("signin") } })
    return res.headers.get("set-cookie")!.split(";")[0]!
  }
  return { call, signIn }
}

const t = "2026-01-01T00:00:00.000Z"
const block = (id: string, text: string, extra: Record<string, unknown> = {}) => ({
  id, type: "paragraph", rev: 0, activeId: `${id}_v`,
  variants: [{ id: `${id}_v`, content: [{ text }], source: "human", createdAt: t }], ...extra
})
const settings = { handle: "amy", title: "Slow Notes", description: "Mornings", themeId: "paper" }

/** A signed-in writer with a blog and one synced post. */
const setUp = async (env: Record<string, string> = {}) => {
  const app = makeApp(env)
  const cookie = await app.signIn("amy@example.com")
  expect((await app.call("PUT", "/api/blog", { cookie, body: settings })).status).toBe(200)
  const sync = await app.call("POST", "/api/posts/p1/sync", {
    cookie,
    body: {
      title: "Kettle time", tags: ["Tea", " #slow  Mornings", "tea"], order: ["b1", "b2"],
      ops: [
        { opId: "o1", blockId: "b1", baseRev: 0, block: {
          ...block("b1", "First version"),
          variants: [
            { id: "b1_v", content: [{ text: "First version" }], source: "human", createdAt: t },
            { id: "b1_ai", content: [{ text: "Unchosen AI version" }], source: "ai", createdAt: t }
          ]
        } },
        { opId: "o2", blockId: "b2", baseRev: 0, block: {
          ...block("b2", ""),
          variants: [{ id: "b2_v", createdAt: t, source: "human", content: [
            { text: "Pick " }, { text: "this", marks: [{ type: "alt", altId: "a1", options: ["this", "that"], activeIndex: 0 }] }
          ] }]
        } }
      ]
    }
  })
  const { post } = (await sync.json()) as { post: { version: number; tags: Array<string> } }
  return { ...app, cookie, version: post.version, tags: post.tags }
}

const publish = (app: Awaited<ReturnType<typeof setUp>>, body: Record<string, unknown> = {}) =>
  app.call("POST", "/api/posts/p1/publish", { cookie: app.cookie, body: { expectedVersion: app.version, themeId: null, ...body } })

describe("tags", () => {
  it("are normalized and deduplicated by the server", async () => {
    const { tags } = await setUp()
    expect(tags).toEqual(["tea", "slow mornings"])
  })

  it("show in the posts list and change last-write-wins", async () => {
    const app = await setUp()
    await app.call("POST", "/api/posts/p1/sync", { cookie: app.cookie, body: { tags: ["coffee"], order: ["b1", "b2"], ops: [] } })
    const list = (await (await app.call("GET", "/api/posts", { cookie: app.cookie })).json()) as Array<{ tags: Array<string> }>
    expect(list[0]!.tags).toEqual(["coffee"])
  })
})

describe("archiving", () => {
  it("is a synced flag on the post: set, listed, and cleared", async () => {
    const app = await setUp()
    const list = async () => (await (await app.call("GET", "/api/posts", { cookie: app.cookie })).json()) as Array<{ archived?: boolean }>
    expect((await list())[0]!.archived).toBeUndefined()
    await app.call("POST", "/api/posts/p1/sync", { cookie: app.cookie, body: { archived: true, order: ["b1", "b2"], ops: [] } })
    expect((await list())[0]!.archived).toBe(true)
    await app.call("POST", "/api/posts/p1/sync", { cookie: app.cookie, body: { archived: false, order: ["b1", "b2"], ops: [] } })
    expect((await list())[0]!.archived).toBeUndefined()
  })
})

describe("blog settings", () => {
  it("starts with no blog, then saves one with its address", async () => {
    const app = makeApp()
    const cookie = await app.signIn("amy@example.com")
    expect(await (await app.call("GET", "/api/blog", { cookie })).json()).toBeNull()
    const saved = await app.call("PUT", "/api/blog", { cookie, body: settings })
    expect(await saved.json()).toEqual({ ...settings, url: "http://pp.test/@amy" })
  })

  it("refuses bad and reserved handles", async () => {
    const app = makeApp()
    const cookie = await app.signIn("amy@example.com")
    for (const handle of ["A", "ab", "-amy", "amy-", "am--y", "a".repeat(31)]) {
      expect((await app.call("PUT", "/api/blog", { cookie, body: { ...settings, handle } })).status, handle).toBe(400)
    }
    for (const handle of ["www", "api", "ns1", "oauth", "docs", "blog", "privacy"]) {
      const res = await app.call("PUT", "/api/blog", { cookie, body: { ...settings, handle } })
      expect(res.status, handle).toBe(403)
      expect(await res.json()).toMatchObject({ _tag: "HandleReserved", handle })
    }
  })

  it("lets an admin take the service's own names, but nobody the infrastructure ones", async () => {
    const app = makeApp({ ADMIN_EMAILS: "boss@example.com", BLOG_DOMAIN: "blogs.test", PUBLIC_URL: "https://app.blogs.test" })
    const boss = await app.signIn("boss@example.com")
    const docs = await app.call("PUT", "/api/blog", { cookie: boss, body: { ...settings, handle: "docs" } })
    expect(docs.status).toBe(200)
    expect(await docs.json()).toMatchObject({ url: "https://docs.blogs.test" })
    for (const handle of ["www", "ns1", "app"]) {
      expect((await app.call("PUT", "/api/blog", { cookie: boss, body: { ...settings, handle } })).status, handle).toBe(403)
    }
    // docs.<domain> is a blog now; app.<domain> stays the app, and www is nothing.
    expect((await app.call("GET", "/", { host: "docs.blogs.test" })).status).toBe(200)
    expect(await (await app.call("GET", "/api/status", { host: "app.blogs.test" })).json()).toMatchObject({ storage: expect.any(String) })
    expect((await app.call("GET", "/api/status", { host: "www.blogs.test" })).status).toBe(404)
    // An ordinary writer still can't.
    const amy = await app.signIn("amy@example.com")
    expect((await app.call("PUT", "/api/blog", { cookie: amy, body: { ...settings, handle: "docs" } })).status).toBe(403)
  })

  it("serves an admin's official blog at /@docs without a blog domain", async () => {
    const app = makeApp({ ADMIN_EMAILS: "boss@example.com" })
    const boss = await app.signIn("boss@example.com")
    expect((await app.call("PUT", "/api/blog", { cookie: boss, body: { ...settings, handle: "docs" } })).status).toBe(200)
    expect((await app.call("GET", "/@docs")).status).toBe(200)
    expect((await app.call("GET", "/@www")).status).toBe(404)
  })

  it("never lets a blog shadow the app's own subdomain", async () => {
    const app = makeApp({ BLOG_DOMAIN: "blogs.test", PUBLIC_URL: "https://writer.blogs.test" })
    const cookie = await app.signIn("amy@example.com")
    const res = await app.call("PUT", "/api/blog", { cookie, body: { ...settings, handle: "writer" } })
    expect(res.status).toBe(403)
    expect((await app.call("GET", "/api/status", { host: "writer.blogs.test" })).status).toBe(200)
  })

  it("gives a handle to one writer only", async () => {
    const app = await setUp()
    const other = await app.signIn("bo@example.com")
    const res = await app.call("PUT", "/api/blog", { cookie: other, body: settings })
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ _tag: "HandleTaken" })
  })

  it("uses subdomains when BLOG_DOMAIN is set", async () => {
    const app = makeApp({ BLOG_DOMAIN: "blogs.test" })
    const cookie = await app.signIn("amy@example.com")
    expect(await (await app.call("PUT", "/api/blog", { cookie, body: settings })).json()).toMatchObject({ url: "https://amy.blogs.test" })
    expect(parseBlogDomain("http://lvh.me:8787/")).toEqual({ protocol: "http:", host: "lvh.me:8787" })
  })
})

describe("accent colour", () => {
  const page = async (app: Awaited<ReturnType<typeof setUp>>, path: string) => {
    const res = await app.call("GET", path)
    const html = await res.text()
    const css = /<style>(.*?)<\/style>/s.exec(html)![1]!
    // The policy allows this page's own stylesheet and no other.
    expect(res.headers.get("content-security-policy"), path).toContain(`style-src 'sha256-${createHash("sha256").update(css).digest("base64")}'`)
    return { css, etag: res.headers.get("etag")! }
  }
  const save = (app: Awaited<ReturnType<typeof setUp>>, tweaks?: unknown) =>
    app.call("PUT", "/api/blog", { cookie: app.cookie, body: { ...settings, ...(tweaks === undefined ? {} : { tweaks }) } })

  it("changes pages already published and cached, on every theme, and can be taken off again", async () => {
    const app = await setUp()
    await publish(app, { themeId: "night" })
    const before = { index: await page(app, "/@amy"), post: await page(app, "/@amy/kettle-time") }
    expect(await (await save(app, { accent: "#1d4ed8" })).json()).toMatchObject({ tweaks: { accent: "#1d4ed8" } })
    const index = await page(app, "/@amy")
    const post = await page(app, "/@amy/kettle-time")
    expect(index.css).toContain("--c-accent:#1d4ed8")
    expect(index.etag).not.toBe(before.index.etag)
    // The post's own theme is dark: the same choice, light enough to read there.
    expect(post.css).toContain(`--c-accent:${readableAccent("night", "#1d4ed8")}`)
    expect(post.etag).not.toBe(before.post.etag)
    expect((await save(app, {})).status).toBe(200)
    expect((await page(app, "/@amy")).css).toBe(before.index.css)
    expect((await page(app, "/@amy/kettle-time")).css).toBe(before.post.css)
  })

  it("is kept when an app that doesn't know it saves the blog", async () => {
    const app = await setUp()
    await save(app, { accent: "#15803d" })
    expect((await save(app)).status).toBe(200)
    expect(await (await app.call("GET", "/api/blog", { cookie: app.cookie })).json()).toMatchObject({ tweaks: { accent: "#15803d" } })
  })

  it("takes a plain colour and nothing else, and drops tweaks that don't exist", async () => {
    const app = await setUp()
    for (const accent of ["red", "#fff", "#c2410c;}body{display:none", "#000000</style>", "url(https://x.test/)", 5]) {
      expect((await save(app, { accent })).status, String(accent)).toBe(400)
    }
    const saved = await (await save(app, { accent: "#15803d", bg: "#000000", css: "body{display:none}" })).json()
    expect(saved).toMatchObject({ tweaks: { accent: "#15803d" } })
    expect(Object.keys((saved as { tweaks: object }).tweaks)).toEqual(["accent"])
  })
})

describe("publishing", () => {
  it("needs a blog first", async () => {
    const app = makeApp()
    const cookie = await app.signIn("amy@example.com")
    await app.call("POST", "/api/posts/p1/sync", { cookie, body: { title: "Hi", order: ["b1"], ops: [{ opId: "o", blockId: "b1", baseRev: 0, block: block("b1", "Text") }] } })
    const res = await app.call("POST", "/api/posts/p1/publish", { cookie, body: { expectedVersion: 1, themeId: null } })
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ _tag: "BlogNotSetUp" })
  })

  it("refuses when the draft moved on since the writer looked", async () => {
    const app = await setUp()
    const res = await publish(app, { expectedVersion: app.version - 1 })
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ _tag: "DraftChanged", currentVersion: app.version })
  })

  it("refuses a post without a title", async () => {
    const app = await setUp()
    const sync = await app.call("POST", "/api/posts/p1/sync", { cookie: app.cookie, body: { title: " ", order: ["b1", "b2"], ops: [] } })
    const { post } = (await sync.json()) as { post: { version: number } }
    const res = await publish(app, { expectedVersion: post.version })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ _tag: "NothingToPublish" })
  })

  it("can't publish someone else's post", async () => {
    const app = await setUp()
    const other = await app.signIn("bo@example.com")
    await app.call("PUT", "/api/blog", { cookie: other, body: { ...settings, handle: "bo" } })
    const res = await app.call("POST", "/api/posts/p1/publish", { cookie: other, body: { expectedVersion: app.version, themeId: null } })
    expect(res.status).toBe(404)
  })

  it("puts out the chosen versions only, at a stable address", async () => {
    const app = await setUp()
    const res = await publish(app)
    expect(res.status).toBe(200)
    const pub = (await res.json()) as { url: string; slug: string; tags: Array<string> }
    expect(pub).toMatchObject({ slug: "kettle-time", url: "http://pp.test/@amy/kettle-time", tags: ["tea", "slow mornings"] })

    const page = await app.call("GET", "/@amy/kettle-time")
    expect(page.status).toBe(200)
    expect(page.headers.get("content-type")).toMatch(/text\/html/)
    const html = await page.text()
    expect(html).toContain("<h1>Kettle time</h1>")
    expect(html).toContain("<p>First version</p>")
    expect(html).toContain("<p>Pick this</p>")
    expect(html).not.toContain("Unchosen AI version")
    expect(html).toContain(`href="http://pp.test/@amy/tags/slow-mornings">#slow mornings</a>`)

    // Renaming the draft doesn't move the published post.
    const sync = await app.call("POST", "/api/posts/p1/sync", { cookie: app.cookie, body: { title: "Kettle time, again", order: ["b1", "b2"], ops: [] } })
    const { post } = (await sync.json()) as { post: { version: number; slug: string } }
    expect(post.slug).toBe("kettle-time-again")
    expect(await (await app.call("GET", "/@amy/kettle-time")).text()).toContain("<h1>Kettle time</h1>")
    const again = (await (await publish({ ...app, version: post.version })).json()) as { slug: string }
    expect(again.slug).toBe("kettle-time")
    expect(await (await app.call("GET", "/@amy/kettle-time")).text()).toContain("<h1>Kettle time, again</h1>")
  })

  it("serves the index, tag pages and the feed", async () => {
    const app = await setUp()
    await publish(app)
    const index = await (await app.call("GET", "/@amy")).text()
    expect(index).toContain(`<a class="post-link" href="http://pp.test/@amy/kettle-time">Kettle time</a>`)
    expect(index).toContain(`<p class="lede">Mornings</p>`)
    expect((await app.call("GET", "/@amy/")).status).toBe(200)

    const tag = await app.call("GET", "/@amy/tags/slow-mornings")
    expect(tag.status).toBe(200)
    expect(await tag.text()).toContain("<h1>#slow mornings</h1>")
    expect((await app.call("GET", "/@amy/tags/nope")).status).toBe(404)

    const feed = await app.call("GET", "/@amy/feed.xml")
    expect(feed.headers.get("content-type")).toMatch(/application\/rss\+xml/)
    const xml = await feed.text()
    expect(xml).toContain("<link>http://pp.test/@amy/kettle-time</link>")
    expect(xml).toContain("<category>tea</category>")
  })

  it("keeps a post's feed id when its title, the blog's address or the domain changes, and links to where it is now", async () => {
    const app = await setUp()
    await publish(app)
    const item = async (path: string, opts: { host?: string } = {}, from = app) => {
      const xml = await (await from.call("GET", path, opts)).text()
      return { ids: xml.match(/<guid.*<\/guid>/g), link: /<item>[\s\S]*?<link>(.*?)<\/link>/.exec(xml)![1] }
    }
    const ids = [`<guid isPermaLink="false">pocketpress:post:p1</guid>`]
    expect(await item("/@amy/feed.xml")).toEqual({ ids, link: "http://pp.test/@amy/kettle-time" })

    expect((await app.call("PUT", "/api/blog", { cookie: app.cookie, body: { ...settings, handle: "amelia" } })).status).toBe(200)
    expect(await item("/@amelia/feed.xml")).toEqual({ ids, link: "http://pp.test/@amelia/kettle-time" })

    // A slug is frozen once published, so a new title moves nothing.
    const sync = await app.call("POST", "/api/posts/p1/sync", { cookie: app.cookie, body: { title: "Tea time", order: ["b1", "b2"], ops: [] } })
    const { post } = (await sync.json()) as { post: { version: number } }
    expect((await app.call("DELETE", "/api/posts/p1/publish", { cookie: app.cookie })).status).toBe(204)
    expect((await publish({ ...app, version: post.version })).status).toBe(200)
    expect(await item("/@amelia/feed.xml")).toEqual({ ids, link: "http://pp.test/@amelia/kettle-time" })
  })

  it("gives the same feed id on a blog subdomain", async () => {
    const app = await setUp({ BLOG_DOMAIN: "blogs.test" })
    await publish(app)
    const xml = await (await app.call("GET", "/feed.xml", { host: "amy.blogs.test" })).text()
    expect(xml).toContain("<link>https://amy.blogs.test/kettle-time</link>")
    expect(xml).toContain(`<guid isPermaLink="false">pocketpress:post:p1</guid>`)
  })

  it("lists live posts for the writer", async () => {
    const app = await setUp()
    await publish(app, { themeId: "night" })
    const list = (await (await app.call("GET", "/api/published", { cookie: app.cookie })).json()) as Array<Record<string, unknown>>
    expect(list).toEqual([expect.objectContaining({ postId: "p1", themeId: "night", draftVersion: app.version, url: "http://pp.test/@amy/kettle-time" })])
  })

  it("uses the post's own theme when it has one", async () => {
    const app = await setUp()
    await publish(app, { themeId: "night" })
    const html = await (await app.call("GET", "/@amy/kettle-time")).text()
    expect(html).toContain("color-scheme:dark")
    expect(await (await app.call("GET", "/@amy")).text()).toContain("color-scheme:light")
  })

  it("takes posts down, and brings them back at the same address", async () => {
    const app = await setUp()
    await publish(app)
    expect((await app.call("DELETE", "/api/posts/p1/publish", { cookie: app.cookie })).status).toBe(204)
    expect((await app.call("GET", "/@amy/kettle-time")).status).toBe(404)
    expect(await (await app.call("GET", "/@amy")).text()).toContain("Nothing here yet.")
    const back = (await (await publish(app)).json()) as { slug: string }
    expect(back.slug).toBe("kettle-time")
    expect((await app.call("GET", "/@amy/kettle-time")).status).toBe(200)
  })

  it("removes a deleted post from the blog", async () => {
    const app = await setUp()
    await publish(app)
    await app.call("DELETE", "/api/posts/p1", { cookie: app.cookie })
    expect((await app.call("GET", "/@amy/kettle-time")).status).toBe(404)
  })

  it("answers unknown blogs with 404", async () => {
    const app = makeApp()
    expect((await app.call("GET", "/@nobody")).status).toBe(404)
    expect((await app.call("GET", "/@NOT_VALID")).status).toBe(404)
  })
})

describe("series", () => {
  type App = Awaited<ReturnType<typeof setUp>>
  const json = async <T>(res: Response) => (await res.json()) as T
  interface SeriesOut { seriesId: string; slug: string; title: string; description: string; url: string; postCount: number }

  const createSeries = async (app: App, title: string, description = "") =>
    json<SeriesOut>(await app.call("POST", "/api/series", { cookie: app.cookie, body: { title, description } }))

  /** Another synced post, ready to publish. */
  const addPost = async (app: App, id: string, title: string) => {
    const res = await app.call("POST", `/api/posts/${id}/sync`, {
      cookie: app.cookie,
      body: { title, order: ["b1"], ops: [{ opId: `o_${id}`, blockId: "b1", baseRev: 0, block: block("b1", `Words of ${title}`) }] }
    })
    return (await json<{ post: { version: number } }>(res)).post.version
  }
  const publishPost = (app: App, id: string, version: number, seriesId?: string | null) =>
    app.call("POST", `/api/posts/${id}/publish`, {
      cookie: app.cookie,
      body: { expectedVersion: version, themeId: null, ...(seriesId === undefined ? {} : { seriesId }) }
    })

  /** Three posts published into one series, in order. */
  const withSeries = async () => {
    const app = await setUp()
    const series = await createSeries(app, "Slow Mornings", "A month of mornings")
    expect((await publish(app, { seriesId: series.seriesId })).status).toBe(200) // p1: Kettle time
    for (const [id, title] of [["p2", "Second cup"], ["p3", "Third cup"]] as const) {
      expect((await publishPost(app, id, await addPost(app, id, title), series.seriesId)).status).toBe(200)
    }
    return { app, series }
  }

  it("needs a blog, and a blog's series are created, renamed and listed", async () => {
    const bare = makeApp()
    const cookie = await bare.signIn("bob@example.com")
    expect((await bare.call("POST", "/api/series", { cookie, body: { title: "X", description: "" } })).status).toBe(409)

    const app = await setUp()
    const made = await createSeries(app, "  Slow Mornings ", "A month of mornings")
    expect(made).toMatchObject({ title: "Slow Mornings", slug: "slow-mornings", postCount: 0, url: "http://pp.test/@amy/series/slow-mornings" })
    const again = await createSeries(app, "Slow Mornings")
    expect(again.slug).toBe("slow-mornings-2")

    const renamed = await json<SeriesOut>(await app.call("PUT", `/api/series/${made.seriesId}`, { cookie: app.cookie, body: { title: "Quiet Mornings", description: "" } }))
    expect(renamed).toMatchObject({ title: "Quiet Mornings", slug: "slow-mornings" }) // the address stays
    expect((await app.call("PUT", "/api/series/nope", { cookie: app.cookie, body: { title: "x", description: "" } })).status).toBe(404)
    expect((await json<Array<SeriesOut>>(await app.call("GET", "/api/series", { cookie: app.cookie }))).map((x) => x.title)).toEqual(["Quiet Mornings", "Slow Mornings"])
  })

  it("keeps series to the writer who made them", async () => {
    const app = await setUp()
    const made = await createSeries(app, "Mine")
    const other = await app.signIn("bob@example.com")
    expect(await json<Array<unknown>>(await app.call("GET", "/api/series", { cookie: other }))).toEqual([])
    expect((await app.call("PUT", `/api/series/${made.seriesId}`, { cookie: other, body: { title: "Stolen", description: "" } })).status).toBe(404)
  })

  it("refuses publishing into a series that doesn't exist", async () => {
    const app = await setUp()
    expect((await publish(app, { seriesId: "ser_nope" })).status).toBe(404)
  })

  it("numbers posts oldest first and links previous and next", async () => {
    const { app } = await withSeries()
    const first = await (await app.call("GET", "/@amy/kettle-time")).text()
    expect(first).toContain(`Part 1 of 3 in <a href="http://pp.test/@amy/series/slow-mornings">Slow Mornings</a>`)
    expect(first).not.toContain("Previous")
    expect(first).toContain(`<a class="next" href="http://pp.test/@amy/second-cup"><small>Next</small>Second cup</a>`)

    const middle = await (await app.call("GET", "/@amy/second-cup")).text()
    expect(middle).toContain("Part 2 of 3")
    expect(middle).toContain(`<a class="prev" href="http://pp.test/@amy/kettle-time"><small>Previous</small>Kettle time</a>`)
    expect(middle).toContain(`<a class="next" href="http://pp.test/@amy/third-cup">`)

    const last = await (await app.call("GET", "/@amy/third-cup")).text()
    expect(last).toContain("Part 3 of 3")
    expect(last).not.toContain("Next</small>")
  })

  it("has a series page in reading order, and lists series on the home page", async () => {
    const { app, series } = await withSeries()
    const page = await app.call("GET", "/@amy/series/slow-mornings")
    expect(page.status).toBe(200)
    const html = await page.text()
    expect(html).toContain("<h1>Slow Mornings</h1>")
    expect(html).toContain(`<p class="lede">A month of mornings</p>`)
    expect([...html.matchAll(/class="post-link"[^>]*>([^<]+)</g)].map((m) => m[1])).toEqual(["Kettle time", "Second cup", "Third cup"])

    const home = await (await app.call("GET", "/@amy")).text()
    expect(home).toContain(`<a href="http://pp.test/@amy/series/slow-mornings">Slow Mornings</a><span>3 parts · A month of mornings</span>`)
    expect((await json<Array<SeriesOut>>(await app.call("GET", "/api/series", { cookie: app.cookie })))[0]!.postCount).toBe(3)
    expect(series.slug).toBe("slow-mornings")
  })

  it("hides a series with nothing live, and renumbers when a post comes down", async () => {
    const app = await setUp()
    const empty = await createSeries(app, "Not yet")
    expect((await app.call("GET", `/@amy/series/${empty.slug}`)).status).toBe(404)
    expect(await (await app.call("GET", "/@amy")).text()).not.toContain("Not yet")

    const { app: full } = await withSeries()
    await full.call("DELETE", "/api/posts/p2/publish", { cookie: full.cookie })
    const last = await (await full.call("GET", "/@amy/third-cup")).text()
    expect(last).toContain("Part 2 of 2")
    expect(last).toContain(`href="http://pp.test/@amy/kettle-time"><small>Previous`)
  })

  it("keeps the series on republish unless told otherwise, and null takes the post out", async () => {
    const { app } = await withSeries()
    const v = (await json<{ version: number }>(await app.call("GET", "/api/posts/p2", { cookie: app.cookie }))).version
    expect((await publishPost(app, "p2", v)).status).toBe(200)
    expect(await (await app.call("GET", "/@amy/second-cup")).text()).toContain("Part 2 of 3")
    expect((await publishPost(app, "p2", v, null)).status).toBe(200)
    const out = await (await app.call("GET", "/@amy/second-cup")).text()
    expect(out).not.toContain(`<p class="series-note">`)
    expect(await (await app.call("GET", "/@amy/third-cup")).text()).toContain("Part 2 of 2")
  })

  it("deleting a series leaves its posts live, outside any series", async () => {
    const { app, series } = await withSeries()
    expect((await app.call("DELETE", `/api/series/${series.seriesId}`, { cookie: app.cookie })).status).toBe(204)
    expect((await app.call("GET", "/@amy/series/slow-mornings")).status).toBe(404)
    const post = await app.call("GET", "/@amy/second-cup")
    expect(post.status).toBe(200)
    expect(await post.text()).not.toContain(`<p class="series-note">`)
    expect(await (await app.call("GET", "/@amy")).text()).not.toContain("Slow Mornings")
  })
})

describe("public pages", () => {
  it("allow no scripts and revalidate by ETag", async () => {
    const app = await setUp()
    await publish(app)
    const res = await app.call("GET", "/@amy/kettle-time")
    expect(res.headers.get("content-security-policy")).toMatch(/^default-src 'none'; style-src 'sha256-[A-Za-z0-9+/=]+'/)
    expect(res.headers.get("cache-control")).toMatch(/s-maxage=60/)
    const etag = res.headers.get("etag")!
    const again = await app.call("GET", "/@amy/kettle-time", { headers: { "if-none-match": etag } })
    expect(again.status).toBe(304)
  })

  it("the CSP hash matches the inline stylesheet", async () => {
    const app = await setUp()
    await publish(app)
    const res = await app.call("GET", "/@amy/kettle-time")
    const html = await res.text()
    const css = /<style>([\s\S]*?)<\/style>/.exec(html)![1]!
    const { createHash } = await import("node:crypto")
    expect(res.headers.get("content-security-policy")).toContain(`'sha256-${createHash("sha256").update(css).digest("base64")}'`)
  })

  it("on a blog subdomain, everything is the blog", async () => {
    const app = await setUp({ BLOG_DOMAIN: "blogs.test" })
    await publish(app)
    const home = await app.call("GET", "/", { host: "amy.blogs.test" })
    expect(home.status).toBe(200)
    expect(await home.text()).toContain(`href="https://amy.blogs.test/kettle-time"`)
    expect((await app.call("GET", "/kettle-time", { host: "amy.blogs.test" })).status).toBe(200)
    // The API isn't reachable from a blog's host.
    expect((await app.call("GET", "/api/status", { host: "amy.blogs.test" })).status).toBe(404)
    expect((await app.call("POST", "/api/auth/link", { host: "amy.blogs.test", body: { email: "a@b.co" } })).status).toBe(405)
    // The writer's own host is untouched.
    expect((await app.call("GET", "/api/status")).status).toBe(200)
    // Path addresses move to the subdomain.
    const moved = await app.call("GET", "/@amy/kettle-time")
    expect(moved.status).toBe(301)
    expect(moved.headers.get("location")).toBe("https://amy.blogs.test/kettle-time")
  })
})

describe("public page edge cases", () => {
  it("answers HEAD like GET without a body, on paths and subdomains", async () => {
    const app = await setUp({ BLOG_DOMAIN: "blogs.test" })
    await publish(app)
    const res = await app.call("HEAD", "/kettle-time", { host: "amy.blogs.test" })
    expect(res.status).toBe(200)
    expect(await res.text()).toBe("")
    const plain = await setUp()
    await publish(plain)
    expect((await plain.call("HEAD", "/@amy/kettle-time")).status).toBe(200)
  })

  it("serves robots.txt and a sitemap for the blog", async () => {
    const app = await setUp()
    await publish(app)
    const robots = await app.call("GET", "/@amy/robots.txt")
    expect(robots.status).toBe(200)
    expect(robots.headers.get("content-type")).toMatch(/text\/plain/)
    expect(await robots.text()).toContain("Sitemap: http://pp.test/@amy/sitemap.xml")
    const sitemap = await app.call("GET", "/@amy/sitemap.xml")
    expect(sitemap.status).toBe(200)
    const xml = await sitemap.text()
    expect(xml).toContain("<loc>http://pp.test/@amy/kettle-time</loc>")
    expect(xml).toContain("<loc>http://pp.test/@amy/</loc>")
  })

  it("reaches posts with an uppercase or percent-encoded path", async () => {
    const app = await setUp()
    await publish(app)
    expect((await app.call("GET", "/@AMY/kettle-time")).status).toBe(200)
    expect((await app.call("GET", "/@amy/kettle%2Dtime")).status).toBe(200)
  })
})
