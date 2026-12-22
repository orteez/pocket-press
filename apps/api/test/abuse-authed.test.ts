import { MAX_ACCOUNT_BYTES, MAX_FRAGMENTS_PER_ACCOUNT, MAX_POSTS_PER_ACCOUNT, MAX_POST_BYTES, MAX_REVISIONS_PER_POST, NEW_ACCOUNT_POSTS_PER_DAY, type Block } from "@pocketpress/schema"
import { ConfigProvider, Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { afterEach, describe, expect, it } from "vitest"
import { FragmentStore } from "../src/FragmentStore.ts"
import { BlogAddress } from "../src/blog.ts"
import { ApiRoutes } from "../src/handlers.ts"
import { Mailer } from "../src/Mailer.ts"
import { applyUpdate, newEntry, PostStore, SEEN_OPS_BYTES_PER_POST } from "../src/PostStore.ts"
import { makeLimiter } from "../src/rateLimit.ts"
import { Publishing } from "../src/Publishing.ts"
import pg from "pg"
import { stores, usingPostgres } from "./layers.ts"

/** A signed-in account behaving badly, against the real routes and stores. */
const apps: Array<{ dispose: () => Promise<void> }> = []
afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.dispose()))
})

const makeApp = (env: Record<string, string> = {}) => {
  const config = ConfigProvider.layer(ConfigProvider.fromEnv({ env }))
  const app = HttpRouter.toWebHandler(
    ApiRoutes.pipe(Layer.provide([stores.pipe(Layer.provide(config)), BlogAddress.layer, Mailer.layerLog, HttpServer.layerServices, config])),
    { disableLogger: true }
  ) as unknown as { handler: (r: Request) => Promise<Response>; dispose: () => Promise<void> }
  apps.push(app)
  const call = (method: string, path: string, opts: { body?: unknown; cookie?: string } = {}) =>
    app.handler(new Request(`http://pp.test${path}`, {
      method,
      headers: { ...(opts.body === undefined ? {} : { "content-type": "application/json" }), ...(opts.cookie ? { cookie: opts.cookie } : {}) },
      ...(opts.body === undefined ? {} : { body: typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body) })
    }))
  const signIn = async (email: string) => {
    const { devLink } = (await (await call("POST", "/api/auth/link", { body: { email } })).json()) as { devLink: string }
    const res = await call("POST", "/api/auth/verify", { body: { token: new URL(devLink).searchParams.get("signin") } })
    return res.headers.get("set-cookie")!.split(";")[0]!
  }
  return { call, signIn }
}

const t = "2026-01-01T00:00:00.000Z"
const block = (id: string, text: string, extra: Record<string, unknown> = {}): Block => ({
  id, type: "paragraph", rev: 0, activeId: `${id}_v`, ...extra,
  variants: [{ id: `${id}_v`, content: [{ text }], source: "human", createdAt: t }]
}) as Block
const op = (b: Block) => ({ opId: `op_${b.id}_${Math.random()}`, blockId: b.id, baseRev: 0, block: b })
const sync = (blocks: Array<Block>, title = "x") => ({ title, order: blocks.map((b) => b.id), ops: blocks.map(op) })

describe("one account behaving badly", () => {
  it("refuses blocks that hide bulk outside their text, and deeply nested settings", async () => {
    const { call, signIn } = makeApp()
    const cookie = await signIn("a@x.test")
    let deep: unknown = "x"
    for (let i = 0; i < 20; i++) deep = [deep]
    const bulky = block("b1", "hi", { attrs: { junk: "y".repeat(500_000) } })
    for (const b of [block("b1", "hi", { attrs: { deep } }), bulky]) {
      const res = await call("POST", "/api/posts/p1/sync", { cookie, body: sync([b]) })
      expect(res.status).toBe(400)
    }
    // A block nested a million levels deep is refused without the server falling over.
    const bomb = `{"title":"x","order":["b"],"ops":[{"opId":"o","blockId":"b","baseRev":0,"block":{"id":"b","type":"paragraph","rev":0,"activeId":"v","variants":[],"attrs":${"[".repeat(500_000)}${"]".repeat(500_000)}}}]}`
    expect((await call("POST", "/api/posts/p1/sync", { cookie, body: bomb })).status).toBeGreaterThanOrEqual(400)
    expect((await call("GET", "/api/status")).status).toBe(200)
  })

  it("stops one post growing past its size limit, but always lets it shrink", async () => {
    const { call, signIn } = makeApp({ WRITES_PER_MINUTE: "100000" })
    const cookie = await signIn("b@x.test")
    const chunk = "z".repeat(99_000)
    let refused: { _tag: string; kind: string; message: string } | undefined
    const blocks: Array<Block> = []
    for (let i = 0; i < 60 && !refused; i++) {
      const b = block(`b${i}`, chunk)
      const res = await call("POST", "/api/posts/big/sync", { cookie, body: { title: "x", order: [...blocks, b].map((x) => x.id), ops: [op(b)] } })
      if (res.status === 200) blocks.push(b)
      else {
        expect(res.status).toBe(413)
        refused = (await res.json()) as typeof refused
      }
    }
    expect(refused).toMatchObject({ _tag: "QuotaExceeded", kind: "post-size" })
    expect(refused!.message).toMatch(/size limit/)
    expect(blocks.length * 99_000).toBeLessThanOrEqual(MAX_POST_BYTES)
    // Shrinking is never refused.
    expect((await call("POST", "/api/posts/big/sync", { cookie, body: { title: "x", order: [blocks[0]!.id], ops: [] } })).status).toBe(200)
  }, 20_000)

  it("caps an account's total storage across posts", async () => {
    const { call, signIn } = makeApp({ WRITES_PER_MINUTE: "100000" })
    const cookie = await signIn("c@x.test")
    const per = Math.floor(MAX_POST_BYTES * 0.9)
    const ids = (i: number) => Array.from({ length: Math.ceil(per / 99_000) }, (_, j) => `b${i}_${j}`)
    const body = (i: number) => ({ title: "x", order: ids(i), ops: ids(i).map((id) => op(block(id, "q".repeat(99_000)))) })
    let last = 200
    let kind = ""
    for (let i = 0; i < Math.ceil(MAX_ACCOUNT_BYTES / per) + 2 && last === 200; i++) {
      const res = await call("POST", `/api/posts/p${i}/sync`, { cookie, body: body(i) })
      last = res.status
      if (last !== 200) kind = ((await res.json()) as { kind: string }).kind
    }
    expect(last).toBe(413)
    expect(kind).toBe("storage")
  }, 20_000)

  it("limits posts and inbox notes per account", async () => {
    const program = Effect.gen(function* () {
      const posts = yield* PostStore
      const frags = yield* FragmentStore
      for (let i = 0; i < MAX_POSTS_PER_ACCOUNT; i++) yield* posts.sync("u1", `p${i}`, { title: `t${i}`, order: [], ops: [] })
      const full = yield* Effect.flip(posts.sync("u1", "one-more", { title: "t", order: [], ops: [] }))
      expect(full).toMatchObject({ _tag: "QuotaExceeded", kind: "posts" })
      // Someone else is unaffected, and editing an existing post still works.
      yield* posts.sync("u2", "other", { title: "t", order: [], ops: [] })
      yield* posts.sync("u1", "p0", { title: "renamed", order: [], ops: [] })
      for (let i = 0; i < MAX_FRAGMENTS_PER_ACCOUNT; i++) yield* frags.save("u1", `f${i}`, { text: "n", createdAt: t, updatedAt: t, usedIn: null })
      const fullInbox = yield* Effect.flip(frags.save("u1", "f-more", { text: "n", createdAt: t, updatedAt: t, usedIn: null }))
      expect(fullInbox).toMatchObject({ _tag: "QuotaExceeded", kind: "fragments" })
      yield* frags.save("u1", "f0", { text: "edited", createdAt: t, updatedAt: "2026-02-01", usedIn: null })
    })
    await Effect.runPromise(program.pipe(Effect.provide(stores), Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })))) as Effect.Effect<void>)
  }, 60_000)

  it("keeps only the latest published revisions of a post", async () => {
    const program = Effect.gen(function* () {
      const posts = yield* PostStore
      const publishing = yield* Publishing
      yield* publishing.saveBlog("u1", { handle: "blogger", title: "B", description: "", themeId: "paper" })
      let version = 0
      for (let i = 0; i < MAX_REVISIONS_PER_POST * 3; i++) {
        yield* posts.sync("u1", "p1", { title: "Hello", order: ["b"], ops: [{ opId: `o${i}`, blockId: "b", baseRev: i, block: { ...block("b", `v${i}`), rev: i + 1 } }] })
        const draft = (yield* posts.get("u1", "p1"))
        if (draft._tag !== "Some") throw new Error("missing")
        version = draft.value.version
        yield* publishing.publish("u1", draft.value, { expectedVersion: version, themeId: null })
        // Publishing the same draft again replaces its revision instead of adding another.
        yield* publishing.publish("u1", draft.value, { expectedVersion: version, themeId: null })
      }
    })
    await Effect.runPromise(program.pipe(Effect.provide(stores), Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })))) as Effect.Effect<void>)
    if (usingPostgres) {
      const pool = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL!, max: 1 })
      const rows = (await pool.query("select jsonb_array_length(revisions) as n from publications where post_id = 'p1'")).rows
      await pool.end()
      expect(rows[0].n).toBe(MAX_REVISIONS_PER_POST)
    }
  }, 60_000)

  it("remembers only a bounded amount of recent op results per post", () => {
    const e = newEntry("u", "t", "t", t)
    for (let i = 0; i < 40; i++) applyUpdate(e, { order: [`b${i}`], ops: [op(block(`b${i}`, "w".repeat(90_000)))] }, t, () => "t")
    let kept = 0
    for (const r of e.seen.values()) kept += JSON.stringify(r).length
    expect(kept).toBeLessThanOrEqual(SEEN_OPS_BYTES_PER_POST + 100_000)
    expect(e.seen.size).toBeGreaterThan(0)
  })

  it("slows a flood of writes, per account, with a typed error", async () => {
    const { call, signIn } = makeApp({ WRITES_PER_MINUTE: "5", PUBLISHES_PER_MINUTE: "100" })
    const cookie = await signIn("d@x.test")
    const other = await signIn("e@x.test")
    const statuses: Array<number> = []
    let body: { _tag: string; retryAfterSeconds: number } | undefined
    for (let i = 0; i < 8; i++) {
      const res = await call("POST", `/api/posts/p${i}/sync`, { cookie, body: sync([block("b", "hi")]) })
      statuses.push(res.status)
      if (res.status === 429) body = (await res.json()) as typeof body
    }
    expect(statuses.slice(0, 5)).toEqual([200, 200, 200, 200, 200])
    expect(statuses.slice(5)).toEqual([429, 429, 429])
    expect(body).toMatchObject({ _tag: "SlowDown" })
    expect(body!.retryAfterSeconds).toBeGreaterThan(0)
    // Another account is unaffected.
    expect((await call("POST", "/api/posts/q/sync", { cookie: other, body: sync([block("b", "hi")]) })).status).toBe(200)
  })

  it("allows a few account downloads an hour, one at a time", async () => {
    const { call, signIn } = makeApp({ EXPORTS_PER_HOUR: "2" })
    const cookie = await signIn("f@x.test")
    const codes = []
    for (let i = 0; i < 3; i++) codes.push((await call("GET", "/api/account/export", { cookie })).status)
    expect(codes).toEqual([200, 200, 429])
  })
})

describe("makeLimiter", () => {
  it("counts per key within a window, then starts again", () => {
    const l = makeLimiter(2, 1000)
    expect([l.take("a", 0), l.take("a", 1), l.take("a", 2)]).toEqual([0, 0, 1])
    expect(l.take("b", 2)).toBe(0)
    expect(l.take("a", 1001)).toBe(0)
  })
})

describe("a brand-new account used for spam", () => {
  it("cannot get more than a day's posts onto the web by publishing them all at once", async () => {
    const { call, signIn } = makeApp()
    const cookie = await signIn("spam@x.test")
    expect((await call("PUT", "/api/blog", { cookie, body: { handle: "spammy", title: "S", description: "", themeId: "paper" } })).status).toBe(200)
    const versions: Array<number> = []
    for (let i = 0; i < 12; i++) {
      const res = await call("POST", `/api/posts/s${i}/sync`, { cookie, body: sync([{ ...block(`sb${i}`, "Buy now") }], `Offer ${i}`) })
      versions.push(((await res.json()) as { post: { version: number } }).post.version)
    }
    const statuses = await Promise.all(versions.map((v, i) =>
      call("POST", `/api/posts/s${i}/publish`, { cookie, body: { expectedVersion: v, themeId: null } }).then((r) => r.status)))
    expect(statuses.filter((s) => s === 200)).toHaveLength(NEW_ACCOUNT_POSTS_PER_DAY)
    expect(statuses.filter((s) => s === 422)).toHaveLength(12 - NEW_ACCOUNT_POSTS_PER_DAY)
  })

  it("cannot free up the day's posts by deleting the ones already published", async () => {
    const { call, signIn } = makeApp()
    const cookie = await signIn("churn@x.test")
    expect((await call("PUT", "/api/blog", { cookie, body: { handle: "churn", title: "S", description: "", themeId: "paper" } })).status).toBe(200)
    const publish = async (i: number) => {
      const res = await call("POST", `/api/posts/c${i}/sync`, { cookie, body: sync([block(`cb${i}`, "Buy now")], `Offer ${i}`) })
      const { post } = (await res.json()) as { post: { version: number } }
      return (await call("POST", `/api/posts/c${i}/publish`, { cookie, body: { expectedVersion: post.version, themeId: null } })).status
    }
    for (let i = 0; i < NEW_ACCOUNT_POSTS_PER_DAY; i++) {
      expect(await publish(i)).toBe(200)
      expect((await call("DELETE", `/api/posts/c${i}`, { cookie })).status).toBe(204)
    }
    expect(await publish(NEW_ACCOUNT_POSTS_PER_DAY)).toBe(422)
  })

  it("cannot stall the server with a post built to be slow to scan", async () => {
    const { call, signIn } = makeApp()
    const cookie = await signIn("slow@x.test")
    expect((await call("PUT", "/api/blog", { cookie, body: { handle: "slow", title: "S", description: "", themeId: "paper" } })).status).toBe(200)
    const nasty = ["a".repeat(99_000), "a.".repeat(49_000), "www.".repeat(24_000), `${".".repeat(99_000)}a`]
    const res = await call("POST", "/api/posts/n/sync", { cookie, body: sync(nasty.map((text, i) => block(`n${i}`, text))) })
    const { post } = (await res.json()) as { post: { version: number } }
    const started = Date.now()
    expect((await call("POST", "/api/posts/n/publish", { cookie, body: { expectedVersion: post.version, themeId: null } })).status).toBeLessThan(500)
    expect(Date.now() - started).toBeLessThan(3000)
  }, 20_000)
})
