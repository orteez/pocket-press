import { NEW_ACCOUNT_DAYS, NEW_ACCOUNT_MAX_LINKS, NEW_ACCOUNT_POSTS_PER_DAY } from "@pocketpress/schema"
import { ConfigProvider, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { afterEach, describe, expect, it, vi } from "vitest"
import { BlogAddress, BlogRoutes } from "../src/blog.ts"
import { ApiRoutes } from "../src/handlers.ts"
import { Mailer } from "../src/Mailer.ts"
import { stores } from "./layers.ts"

/** The spam checks on publish (README §9), against the real routes and stores. */
const apps: Array<{ dispose: () => Promise<void> }> = []
afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(apps.splice(0).map((a) => a.dispose()))
})

const makeApp = (env: Record<string, string> = {}) => {
  const config = ConfigProvider.layer(ConfigProvider.fromEnv({ env }))
  const app = HttpRouter.toWebHandler(
    Layer.mergeAll(ApiRoutes, BlogRoutes).pipe(Layer.provide([
      stores.pipe(Layer.provide(config)), BlogAddress.layer.pipe(Layer.provide(config)), Mailer.layerLog, HttpServer.layerServices, config
    ])),
    { disableLogger: true }
  ) as unknown as { handler: (r: Request) => Promise<Response>; dispose: () => Promise<void> }
  apps.push(app)
  const call = (method: string, path: string, opts: { body?: unknown; cookie?: string; headers?: Record<string, string> } = {}) =>
    app.handler(new Request(`http://pp.test${path}`, {
      method,
      headers: { ...(opts.body === undefined ? {} : { "content-type": "application/json" }), ...(opts.cookie ? { cookie: opts.cookie } : {}), ...opts.headers },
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
type Run = { text: string; marks?: Array<Record<string, unknown>> }
const link = (text: string, href: string): Run => ({ text, marks: [{ type: "link", href }] })
const words = (n: number): Run => ({ text: Array.from({ length: n }, () => "word").join(" ") + " " })
const links = (n: number): Array<Run> => Array.from({ length: n }, (_, i) => link(`site ${i} `, `https://site${i}.example/`))
const paragraph = (runs: Array<Run>, extra: Record<string, unknown> = {}) => ({
  id: "b1", type: "paragraph", rev: 0, activeId: "v", variants: [{ id: "v", content: runs, source: "human", createdAt: t }], ...extra
})

/** A signed-in writer with a blog. */
const writer = async (env: Record<string, string> = {}, email = "new@example.com") => {
  const app = makeApp(env)
  const cookie = await app.signIn(email)
  expect((await app.call("PUT", "/api/blog", { cookie, body: { handle: "amy", title: "Notes", description: "", themeId: "paper" } })).status).toBe(200)
  const write = async (postId: string, block: Record<string, unknown>, title = "A day") => {
    const res = await app.call("POST", `/api/posts/${postId}/sync`, {
      cookie, body: { title, order: ["b1"], ops: [{ opId: `op_${postId}_${Math.random()}`, blockId: "b1", baseRev: 0, block }] }
    })
    expect(res.status).toBe(200)
    return ((await res.json()) as { post: { version: number } }).post.version
  }
  const publish = async (postId: string, version: number) => {
    const res = await app.call("POST", `/api/posts/${postId}/publish`, { cookie, body: { expectedVersion: version, themeId: null } })
    const body = (await res.json()) as { _tag?: string; reason?: string; message?: string }
    return { status: res.status, ...body }
  }
  const post = async (block: Record<string, unknown>, title?: string, postId = "p1") => publish(postId, await write(postId, block, title))
  return { ...app, cookie, write, publish, post }
}

const later = (days: number) => {
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(Date.now() + days * 24 * 60 * 60_000)
}

describe("outbound links from a new account", () => {
  it("go out up to the limit, and one more is refused with a reason the writer can act on", async () => {
    const { post, call } = await writer()
    expect((await post(paragraph([words(200), ...links(NEW_ACCOUNT_MAX_LINKS)]))).status).toBe(200)
    const over = await post(paragraph([words(200), ...links(NEW_ACCOUNT_MAX_LINKS + 1)]), "More", "p2")
    expect(over).toMatchObject({ status: 422, _tag: "PublishRefused", reason: "too-many-links" })
    expect(over.message).toBe("New accounts can link out 5 times in a post, and this one has 6. Remove some links and try again.")
    expect((await call("GET", "/@amy/more")).status).toBe(404)
  })

  it("include alternative phrases, lists, images, titles and written-out addresses", async () => {
    const { post } = await writer()
    const alt = links(6).map((r, i) => ({ ...r, marks: [...r.marks!, { type: "alt", altId: `a${i}`, options: [r.text, "x"], activeIndex: 0 }] }))
    expect((await post(paragraph([words(200), ...alt]))).reason).toBe("too-many-links")
    const list = paragraph([words(200), link("a\nb\nc\nd\ne\nf", "https://site.example/")], { type: "list" })
    expect((await post(list, "List", "p2")).reason).toBe("too-many-links")
    const image = paragraph([words(200), ...links(5)], { type: "image", attrs: { src: "https://pictures.example/a.png" } })
    expect((await post(image, "Image", "p3")).reason).toBe("too-many-links")
    const written = paragraph([words(200), ...links(4), { text: " see https://a.example/x and www." }, { text: "b.example", marks: [{ type: "bold" }] }])
    expect((await post(written, "Written", "p4")).reason).toBe("too-many-links")
    expect((await post(paragraph([words(200), ...links(5)]), "Read www.c.example", "p5")).reason).toBe("too-many-links")
  })

  it("don't count the writer's own blog, or one link split by formatting", async () => {
    const { post } = await writer({ PUBLIC_URL: "http://pp.test" })
    const own = Array.from({ length: 8 }, (_, i) => link(`earlier ${i} `, i % 2 ? "/@amy/earlier" : "http://pp.test/@amy/earlier"))
    const split: Array<Run> = Array.from({ length: 8 }, (_, i) => ({
      text: `part${i} `, marks: [{ type: "link", href: "https://one.example/" }, ...(i % 2 ? [{ type: "bold" }] : [])]
    }))
    expect((await post(paragraph([words(200), ...own, ...split]))).status).toBe(200)
  })

  it("can't be passed off as the blog's own by forging the Host header", async () => {
    const { write, call, cookie } = await writer()
    const version = await write("p1", paragraph([words(200), ...links(6).map((r) => link(r.text, "https://spam.example/"))].flatMap((r, i) => (i ? [{ text: " " }, r] : [r]))))
    const res = await call("POST", "/api/posts/p1/publish", { cookie, headers: { host: "spam.example", "x-forwarded-host": "spam.example" }, body: { expectedVersion: version, themeId: null } })
    expect(res.status).toBe(422)
  })

  it("may not make up most of the post", async () => {
    const { post } = await writer()
    expect((await post(paragraph(links(2)))).status).toBe(200)
    expect((await post(paragraph(links(3)), "Dense", "p2")).reason).toBe("link-density")
    expect((await post(paragraph([words(60), ...links(3)]), "Roomy", "p3")).status).toBe(200)
  })

  it("are only counted in the versions that are published", async () => {
    const { post } = await writer()
    const block = paragraph([words(20)])
    block.variants.push({ id: "other", content: links(9), source: "ai", createdAt: t })
    expect((await post(block)).status).toBe(200)
  })
})

describe("listed domains", () => {
  it("are refused however they're written, subdomains included", async () => {
    const { post } = await writer()
    const tries = [
      link("here", "https://iplogger.org/x"), link("here", "HTTPS://Sub.IPLogger.ORG./x"),
      link("here", "grabify.link/abc"), link("here", "https:\\\\www.grabify.link"), link("here", "mailto:a@yip.su"), { text: "go to 2no.co today" }, { text: "(see Grabify.Link.)" }
    ]
    for (const [i, run] of tries.entries()) {
      expect((await post(paragraph([words(30), run]), "Try", `p${i}`)).reason, JSON.stringify(run)).toBe("blocked-domain")
    }
    expect((await post(paragraph([words(30), { text: "notiplogger.org.example and Node.js" }]), "Fine", "ok")).status).toBe(200)
  })

  it("include link shorteners, for new accounts and only as links", async () => {
    const { post } = await writer()
    expect((await post(paragraph([words(30), link("here", "https://bit.ly/abc")]))).reason).toBe("shortener")
    expect((await post(paragraph([words(30), { text: "I stopped using bit.ly last year." }]), "Talk", "p2")).status).toBe(200)
  })

  it("are kept out of the blog's and a series' title and description", async () => {
    const { call, cookie } = await writer()
    const blog = { handle: "amy", title: "Notes", description: "Free things at iplogger.org", themeId: "paper" }
    const saved = await call("PUT", "/api/blog", { cookie, body: blog })
    expect(saved.status).toBe(422)
    expect(((await saved.json()) as { reason: string }).reason).toBe("blocked-domain")
    expect((await call("POST", "/api/series", { cookie, body: { title: "grabify.link", description: "" } })).status).toBe(422)
    const created = await call("POST", "/api/series", { cookie, body: { title: "Tea", description: "" } })
    const { seriesId } = (await created.json()) as { seriesId: string }
    expect((await call("PUT", `/api/series/${seriesId}`, { cookie, body: { title: "Tea", description: "yip.su" } })).status).toBe(422)
  })
})

describe("publishing volume on a new account", () => {
  it("allows a day's worth of new posts, any number of updates, and more the next day", async () => {
    const { write, publish, call, cookie } = await writer()
    const versions: Array<number> = []
    for (let i = 0; i < NEW_ACCOUNT_POSTS_PER_DAY; i++) {
      versions.push(await write(`p${i}`, paragraph([words(20)]), `Post ${i}`))
      expect((await publish(`p${i}`, versions[i]!)).status).toBe(200)
    }
    const extra = await write("extra", paragraph([words(20)]), "Extra")
    expect(await publish("extra", extra)).toMatchObject({ status: 422, reason: "too-many-posts" })
    expect((await publish("p0", versions[0]!)).status).toBe(200)
    // Taking a post down doesn't make room.
    expect((await call("DELETE", "/api/posts/p1/publish", { cookie })).status).toBe(204)
    expect((await publish("extra", extra)).status).toBe(422)
    later(1.01)
    expect((await publish("extra", extra)).status).toBe(200)
  })
})

describe("who isn't bothered", () => {
  const heavy = () => paragraph([...links(12), link("short", "https://bit.ly/a")])

  it("an established account can publish many linky posts, but still not a listed domain", async () => {
    const app = await writer()
    later(NEW_ACCOUNT_DAYS)
    for (let i = 0; i <= NEW_ACCOUNT_POSTS_PER_DAY; i++) expect((await app.post(heavy(), `Post ${i}`, `p${i}`)).status).toBe(200)
    expect((await app.post(paragraph([link("x", "https://iplogger.org")]), "Bad", "bad")).reason).toBe("blocked-domain")
  })

  it("an admin can publish anything, from the first day", async () => {
    const app = await writer({ ADMIN_EMAILS: "boss@example.com" }, "boss@example.com")
    for (let i = 0; i <= NEW_ACCOUNT_POSTS_PER_DAY; i++) expect((await app.post(heavy(), `Post ${i}`, `p${i}`)).status).toBe(200)
    expect((await app.post(paragraph([link("x", "https://iplogger.org")]), "Example", "bad")).status).toBe(200)
  })
})
