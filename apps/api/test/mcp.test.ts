import { Moderation } from "../src/Moderation.ts"
import { Option } from "effect"
import { ConfigProvider, Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { afterEach, describe, expect, it } from "vitest"
import { ApiRoutes } from "../src/handlers.ts"
import { viewsLayer, accountsWithPolicy, postStoreLayer } from "./layers.ts"
import { Mailer } from "../src/Mailer.ts"
import { markAlternatives, McpRoutes } from "../src/mcp.ts"
import { AiStore } from "../src/AiStore.ts"
import { MailStore } from "../src/MailStore.ts"
import { FragmentStore } from "../src/FragmentStore.ts"
import { PostStore } from "../src/PostStore.ts"
import { ImageFiles } from "../src/ImageFiles.ts"
import { ImageStore } from "../src/ImageStore.ts"
import { Publishing } from "../src/Publishing.ts"
import { Subscribers } from "../src/Subscribers.ts"
import { BlogAddress } from "../src/blog.ts"

const apps: Array<{ dispose: () => Promise<void> }> = []
afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.dispose()))
})

type Store = typeof PostStore.Service
/** The in-memory store, with `beforeUpdate` run just before each assistant write lands. */
const storeWith = (beforeUpdate: (s: Store, ownerId: string, postId: string) => Effect.Effect<void>) =>
  Layer.effect(PostStore, Effect.gen(function* () {
    const s = yield* PostStore
    return { ...s, updateBlocks: (o, p, ops) => Effect.andThen(beforeUpdate(s, o, p), s.updateBlocks(o, p, ops)) } satisfies Store
  })).pipe(Layer.provide(postStoreLayer))

const makeApp = (posts: Layer.Layer<PostStore> = postStoreLayer) => {
  const app = HttpRouter.toWebHandler(
    Layer.mergeAll(ApiRoutes, McpRoutes).pipe(Layer.provide([
      posts, FragmentStore.layerMemory, Publishing.layerMemory, Moderation.layerMemory, AiStore.layerMemory, MailStore.layerMemory, Subscribers.layerMemory, viewsLayer, ImageStore.layerMemory, ImageFiles.layerMemory, BlogAddress.layer, accountsWithPolicy, Mailer.layerLog, HttpServer.layerServices,
      ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))
    ])),
    { disableLogger: true }
  ) as unknown as { handler: (r: Request) => Promise<Response>; dispose: () => Promise<void> }
  apps.push(app)
  const call = (method: string, path: string, opts: { body?: unknown; headers?: Record<string, string> } = {}) =>
    app.handler(new Request(`http://pp.test${path}`, {
      method,
      headers: { ...(opts.body === undefined ? {} : { "content-type": "application/json" }), ...opts.headers },
      ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) })
    }))
  const json = async <T>(res: Promise<Response>) => {
    const text = await (await res).text()
    return (text ? JSON.parse(text) : undefined) as T
  }

  /** A writer, signed in, with a session cookie and an MCP access token. */
  const writer = async (email: string) => {
    const { devLink } = await json<{ devLink: string }>(call("POST", "/api/auth/link", { body: { email } }))
    const verify = await call("POST", "/api/auth/verify", { body: { token: new URL(devLink).searchParams.get("signin") } })
    const cookie = verify.headers.get("set-cookie")!.split(";")[0]!
    const { token, tokenId } = await json<{ token: string; tokenId: string }>(call("POST", "/api/tokens", { body: { name: "Claude" }, headers: { cookie } }))
    const api = <T>(method: string, path: string, body?: unknown) =>
      json<T>(call(method, `/api${path}`, { headers: { cookie }, ...(body === undefined ? {} : { body }) }))
    return { cookie, token, tokenId, api }
  }

  /** Minimal MCP client over Streamable HTTP (JSON responses). */
  const mcp = async (token: string) => {
    const base = { authorization: `Bearer ${token}`, accept: "application/json, text/event-stream" }
    const init = await call("POST", "/mcp", {
      headers: base,
      body: { jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } }
    })
    expect(init.status).toBe(200)
    const headers = { ...base, "mcp-session-id": init.headers.get("mcp-session-id")!, "mcp-protocol-version": "2025-06-18" }
    await call("POST", "/mcp", { headers, body: { jsonrpc: "2.0", method: "notifications/initialized" } })
    let n = 1
    const send = (method: string, params?: unknown) =>
      json<{ result?: any; error?: { message: string } }>(call("POST", "/mcp", { headers, body: { jsonrpc: "2.0", id: n++, method, params } }))
    const rpc = async (method: string, params?: unknown) => {
      const body = await send(method, params)
      if (body.error) throw new Error(JSON.stringify(body.error))
      return body.result
    }
    /** A tool result; invalid arguments (a protocol error) count as an error too. */
    const tool = async (name: string, args: Record<string, unknown> = {}) => {
      const body = await send("tools/call", { name, arguments: args })
      if (body.error) return { isError: true, data: undefined, text: body.error.message }
      const r = body.result
      const text = r.content?.[0]?.text as string
      return { isError: r.isError as boolean, data: r.structuredContent ?? (r.isError ? undefined : JSON.parse(text)), text }
    }
    return { rpc, tool }
  }
  return { call, writer, mcp }
}

const t = "2026-01-01T00:00:00.000Z"
const block = (id: string, text: string) => ({
  id, type: "paragraph", rev: 0, activeId: `${id}_v`,
  variants: [{ id: `${id}_v`, content: [{ text }], source: "human", createdAt: t }]
})
interface Draft { title: string; blocks: Array<{ id: string; rev: number; activeId: string; conflict?: boolean; variants: Array<{ id: string; source: string; mode?: string; content: Array<{ text: string; marks?: Array<any> }> }> }> }

/** A post written by the human on a device. */
const seedPost = async (api: <T>(m: string, p: string, b?: unknown) => Promise<T>) => {
  await api("POST", "/posts/p1/sync", {
    title: "Morning", order: ["b1", "b2"],
    ops: [
      { opId: "o1", blockId: "b1", baseRev: 0, block: block("b1", "I like slow mornings by the window.") },
      { opId: "o2", blockId: "b2", baseRev: 0, block: block("b2", "Coffee first.") }
    ]
  })
}

describe("MCP access", () => {
  it("refuses requests without a valid token", async () => {
    const { call } = makeApp()
    expect((await call("POST", "/mcp", { body: {} })).status).toBe(401)
    expect((await call("POST", "/mcp", { body: {}, headers: { authorization: "Bearer ppat_nope" } })).status).toBe(401)
  })

  it("lists the tools, with read-only hints on the readers", async () => {
    const { writer, mcp } = makeApp()
    const { tools } = await (await mcp((await writer("a@b.co")).token)).rpc("tools/list")
    expect(tools.map((x: { name: string }) => x.name).sort()).toEqual(["add_alternatives", "add_version", "create_draft", "list_fragments", "list_posts", "read_post"])
    const hints = Object.fromEntries(tools.map((x: any) => [x.name, x.annotations.readOnlyHint]))
    expect(hints).toMatchObject({ list_posts: true, list_fragments: true, read_post: true, create_draft: false, add_version: false })
  })

  it("stops working once the token is revoked, and never lists the secret", async () => {
    const { writer, mcp, call } = makeApp()
    const w = await writer("a@b.co")
    const tokens = await w.api<Array<Record<string, unknown>>>("GET", "/tokens")
    expect(tokens).toHaveLength(1)
    expect(tokens[0]).not.toHaveProperty("token")
    expect(JSON.stringify(tokens)).not.toContain(w.token)
    await mcp(w.token)
    await w.api("DELETE", `/tokens/${w.tokenId}`)
    expect((await call("POST", "/mcp", { body: {}, headers: { authorization: `Bearer ${w.token}` } })).status).toBe(401)
  })
})

describe("MCP tools", () => {
  it("list and read the writer's posts, and only theirs", async () => {
    const { writer, mcp } = makeApp()
    const alice = await writer("alice@b.co")
    const bob = await writer("bob@b.co")
    await seedPost(alice.api)

    const a = await mcp(alice.token)
    const list = await a.tool("list_posts")
    expect(list.data).toBeDefined()
    const read = await a.tool("read_post", { postId: "p1" })
    expect(read.data).toMatchObject({
      title: "Morning",
      blocks: [{ blockId: "b1", text: "I like slow mornings by the window.", versions: [{ source: "human", active: true }] }, { blockId: "b2" }]
    })

    const b = await mcp(bob.token)
    expect(JSON.stringify((await b.tool("list_posts")).data)).not.toContain("p1")
    const peek = await b.tool("read_post", { postId: "p1" })
    expect(peek.isError).toBe(true)
    expect(peek.text).toContain("No post p1")
  })

  it("list_fragments reads the inbox, oldest first, without used ones unless asked", async () => {
    const { writer, mcp } = makeApp()
    const w = await writer("w@b.co")
    const f = (text: string, createdAt: string, usedIn: string | null = null) => ({ text, createdAt, updatedAt: createdAt, usedIn })
    await w.api("PUT", "/fragments/f1", f("first", "2026-01-01T00:00:00.000Z"))
    await w.api("PUT", "/fragments/f2", f("second", "2026-01-02T00:00:00.000Z"))
    await w.api("PUT", "/fragments/f3", f("used", "2026-01-03T00:00:00.000Z", "p1"))
    const m = await mcp(w.token)
    type Page = { fragments: Array<{ text: string; usedIn: string | null }>; total: number; nextOffset?: number }
    expect(((await m.tool("list_fragments")).data as Page).fragments.map((x) => x.text)).toEqual(["first", "second"])
    const all = ((await m.tool("list_fragments", { includeUsed: true })).data as Page).fragments
    expect(all.map((x) => [x.text, x.usedIn])).toEqual([["first", null], ["second", null], ["used", "p1"]])

    const other = await writer("other@b.co")
    expect((await (await mcp(other.token)).tool("list_fragments")).data).toEqual({ fragments: [], total: 0 })

    const first = (await m.tool("list_fragments", { limit: 1 })).data as Page
    expect([first.fragments.map((x) => x.text), first.total, first.nextOffset]).toEqual([["first"], 2, 1])
    const last = (await m.tool("list_fragments", { limit: 1, offset: 1 })).data as Page
    expect([last.fragments.map((x) => x.text), last.total, last.nextOffset]).toEqual([["second"], 2, undefined])
    expect(((await m.tool("list_fragments", { query: "SECO" })).data as Page).fragments.map((x) => x.text)).toEqual(["second"])
  })

  it("list_posts returns 50 at a time with where to go on, and finds posts by title or tag", async () => {
    const { writer, mcp } = makeApp()
    const w = await writer("a@b.co")
    for (let i = 0; i < 52; i++) {
      await w.api("POST", `/posts/p${i}/sync`, { title: `Post ${i}`, order: [], ops: [], ...(i === 7 ? { tags: ["bread"] } : {}) })
    }
    const m = await mcp(w.token)
    type Page = { posts: Array<{ postId: string; tags: Array<string>; archived: boolean }>; total: number; nextOffset?: number }
    const first = (await m.tool("list_posts")).data as Page
    expect([first.posts.length, first.total, first.nextOffset]).toEqual([50, 52, 50])
    const rest = (await m.tool("list_posts", { offset: first.nextOffset })).data as Page
    expect([rest.posts.length, rest.total, rest.nextOffset]).toEqual([2, 52, undefined])
    expect(new Set([...first.posts, ...rest.posts].map((p) => p.postId)).size).toBe(52)

    expect(((await m.tool("list_posts", { query: "post 51" })).data as Page).posts.map((p) => p.postId)).toEqual(["p51"])
    expect(((await m.tool("list_posts", { query: "Bread" })).data as Page).posts).toMatchObject([{ postId: "p7", tags: ["bread"], archived: false }])
    for (const bad of [{ limit: 0 }, { limit: 201 }, { limit: 1.5 }, { offset: -1 }]) expect((await m.tool("list_posts", bad)).isError, JSON.stringify(bad)).toBe(true)
  })

  it("create_draft writes lists and smaller headings, and read_post reports them", async () => {
    const { writer, mcp } = makeApp()
    const w = await writer("a@b.co")
    const m = await mcp(w.token)
    const { data } = await m.tool("create_draft", {
      title: "Packing",
      blocks: [
        { type: "heading", text: "Bag", level: 3 }, { type: "list", text: "socks\nbook" }, { type: "list", text: "pack\nleave", ordered: true }
      ]
    })
    const draft = await w.api<{ blocks: Array<{ type: string; attrs?: unknown }> }>("GET", `/posts/${data.postId}`)
    expect(draft.blocks.map((b) => [b.type, b.attrs])).toEqual([["heading", { level: 3 }], ["list", undefined], ["list", { ordered: true }]])
    expect((await m.tool("read_post", { postId: data.postId })).data).toMatchObject({
      tags: [], archived: false,
      blocks: [{ type: "heading", level: 3 }, { type: "list", ordered: false, text: "socks\nbook" }, { type: "list", ordered: true, text: "pack\nleave" }]
    })
  })

  it("create_draft makes a new post marked as AI", async () => {
    const { writer, mcp } = makeApp()
    const w = await writer("a@b.co")
    const r = await (await mcp(w.token)).tool("create_draft", {
      title: "Slow mornings", blocks: [{ type: "heading", text: "Why" }, { type: "paragraph", text: "Because." }]
    })
    expect(r.isError).toBe(false)
    const draft = await w.api<Draft>("GET", `/posts/${r.data.postId}`)
    expect(draft.title).toBe("Slow mornings")
    expect(draft.blocks.map((b) => b.variants[0]!.source)).toEqual(["ai", "ai"])
  })

  it("add_version adds an AI version without changing the writer's choice", async () => {
    const { writer, mcp } = makeApp()
    const w = await writer("a@b.co")
    await seedPost(w.api)
    const m = await mcp(w.token)
    const r = await m.tool("add_version", { postId: "p1", blockId: "b1", text: "Slow mornings by the window: my favourite.", mode: "punchier" })
    expect(r.isError).toBe(false)
    const b1 = (await w.api<Draft>("GET", "/posts/p1")).blocks[0]!
    expect(b1.activeId).toBe("b1_v")
    expect(b1.variants.map((v) => [v.source, v.mode ?? null])).toEqual([["human", null], ["ai", "punchier"]])
    expect(b1.rev).toBe(2)
    // The same text again is a no-op.
    await m.tool("add_version", { postId: "p1", blockId: "b1", text: "Slow mornings by the window: my favourite." })
    expect((await w.api<Draft>("GET", "/posts/p1")).blocks[0]!.variants).toHaveLength(2)
  })

  it("add_version stops at the version cap instead of evicting anything", async () => {
    const { writer, mcp } = makeApp()
    const w = await writer("a@b.co")
    await seedPost(w.api)
    const m = await mcp(w.token)
    for (let i = 1; i <= 4; i++) expect((await m.tool("add_version", { postId: "p1", blockId: "b1", text: `v${i}` })).isError).toBe(false)
    const full = await m.tool("add_version", { postId: "p1", blockId: "b1", text: "one more" })
    expect(full.isError).toBe(true)
    expect(full.text).toContain("already has 5 versions")
    const b1 = (await w.api<Draft>("GET", "/posts/p1")).blocks[0]!
    expect(b1.variants[0]!.content[0]!.text).toBe("I like slow mornings by the window.")
  })

  it("a device editing the same block keeps both: nothing the writer typed is lost", async () => {
    const { writer, mcp } = makeApp()
    const w = await writer("a@b.co")
    await seedPost(w.api)
    await (await mcp(w.token)).tool("add_version", { postId: "p1", blockId: "b1", text: "AI take" })
    // The phone edits b1 based on rev 1, not knowing about the AI version.
    const res = await w.api<{ results: Array<{ status: string }> }>("POST", "/posts/p1/sync", {
      order: ["b1", "b2"], ops: [{ opId: "o3", blockId: "b1", baseRev: 1, block: block("b1", "I like slow, quiet mornings.") }]
    })
    expect(res.results[0]!.status).toBe("Conflict")
    const texts = (await w.api<Draft>("GET", "/posts/p1")).blocks[0]!.variants.map((v) => v.content[0]!.text)
    expect(texts).toEqual(["I like slow mornings by the window.", "AI take", "I like slow, quiet mornings."])
  })

  it("an assistant write racing the writer's edit retries on the new text, and never makes a conflict", async () => {
    // The writer's phone saves b1 between the assistant reading it and writing back.
    let raced = false
    const { writer, mcp } = makeApp(storeWith((s, ownerId, postId) => {
      if (raced) return Effect.void
      raced = true
      return s.get(ownerId, postId).pipe(
        Effect.flatMap((post) => {
          const b1 = post.pipe(Option.getOrThrow).blocks[0]!
          return s.sync(ownerId, postId, {
            order: ["b1", "b2"],
            ops: [{ opId: "phone", blockId: "b1", baseRev: b1.rev, block: { ...block("b1", "I like slow, quiet mornings."), rev: b1.rev } as never }]
          })
        }),
        Effect.orDie,
        Effect.asVoid
      )
    }))
    const w = await writer("a@b.co")
    await seedPost(w.api)
    const r = await (await mcp(w.token)).tool("add_alternatives", { postId: "p1", blockId: "b1", phrase: "slow", options: ["unhurried"] })
    expect(r.isError).toBe(false)
    expect(raced).toBe(true)
    const b1 = (await w.api<Draft>("GET", "/posts/p1")).blocks[0]!
    expect(b1.conflict).toBeFalsy()
    expect(b1.variants).toHaveLength(1)
    // The writer's words, with the assistant's alternatives on top.
    expect(b1.variants[0]!.content.map((c) => c.text).join("")).toBe("I like slow, quiet mornings.")
    expect(b1.variants[0]!.content.some((c) => c.marks?.some((m) => m.type === "alt"))).toBe(true)
  })

  it("add_alternatives marks a phrase without changing the text", async () => {
    const { writer, mcp } = makeApp()
    const w = await writer("a@b.co")
    await seedPost(w.api)
    const m = await mcp(w.token)
    const r = await m.tool("add_alternatives", { postId: "p1", blockId: "b1", phrase: "slow", options: ["unhurried", "quiet"] })
    expect(r.data).toEqual({ blockId: "b1", options: ["slow", "unhurried", "quiet"] })
    const content = (await w.api<Draft>("GET", "/posts/p1")).blocks[0]!.variants[0]!.content
    expect(content.map((c) => c.text).join("")).toBe("I like slow mornings by the window.")
    expect(content[1]).toMatchObject({ text: "slow", marks: [{ type: "alt", options: ["slow", "unhurried", "quiet"], activeIndex: 0 }] })

    const missing = await m.tool("add_alternatives", { postId: "p1", blockId: "b1", phrase: "evening", options: ["night"] })
    expect(missing.isError).toBe(true)
    // Already has alternatives: refused rather than nested.
    expect((await m.tool("add_alternatives", { postId: "p1", blockId: "b1", phrase: "slow", options: ["lazy"] })).isError).toBe(true)
  })

  it("rejects bad input", async () => {
    const { writer, mcp } = makeApp()
    const w = await writer("a@b.co")
    await seedPost(w.api)
    const m = await mcp(w.token)
    expect((await m.tool("add_version", { postId: "p1", blockId: "nope", text: "x" })).isError).toBe(true)
    expect((await m.tool("add_version", { postId: "p1", blockId: "b1", text: "" })).isError).toBe(true)
    expect((await m.tool("create_draft", { title: "x", blocks: [] })).isError).toBe(true)
  })
})

describe("markAlternatives", () => {
  it("splits a run and keeps its other marks", () => {
    const out = markAlternatives([{ text: "a bold move", marks: [{ type: "bold" }] }], "bold", ["brave"])
    expect(Option.getOrThrow(out)).toMatchObject([
      { text: "a ", marks: [{ type: "bold" }] },
      { text: "bold", marks: [{ type: "bold" }, { type: "alt", options: ["bold", "brave"] }] },
      { text: " move", marks: [{ type: "bold" }] }
    ])
  })

  it("finds nothing across runs", () => {
    expect(Option.isNone(markAlternatives([{ text: "a b" }, { text: "old" }], "bold", ["x"]))).toBe(true)
  })
})

describe("sync request limits", () => {
  const post = async (limits: Array<{ name: string; body: unknown }>) => {
    const { writer, call } = makeApp()
    const w = await writer("a@b.co")
    const out: Record<string, number> = {}
    for (const l of limits) out[l.name] = (await call("POST", "/api/posts/p1/sync", { body: l.body, headers: { cookie: w.cookie } })).status
    return out
  }
  const op = (b: ReturnType<typeof block>, over: Record<string, unknown> = {}) => ({ opId: "o", blockId: b.id, baseRev: 0, block: b, ...over })

  it("refuses requests that are malformed or oversized, and accepts a normal one", async () => {
    const b = block("b1", "hello")
    const status = await post([
      { name: "ok", body: { order: ["b1"], ops: [op(b)] } },
      { name: "idMismatch", body: { order: ["b1"], ops: [op(b, { blockId: "other" })] } },
      { name: "noActive", body: { order: ["b1"], ops: [op({ ...b, activeId: "missing" })] } },
      { name: "negativeRev", body: { order: ["b1"], ops: [op(b, { baseRev: -1 })] } },
      { name: "hugeTitle", body: { title: "x".repeat(301), order: [], ops: [] } },
      { name: "hugeBlock", body: { order: ["b1"], ops: [op(block("b1", "x".repeat(100_001)))] } },
      { name: "tooManyOps", body: { order: [], ops: Array.from({ length: 501 }, (_, i) => op(block(`b${i}`, "x"), { opId: `o${i}` })) } }
    ])
    expect(status.ok).toBe(200)
    for (const k of Object.keys(status).filter((k) => k !== "ok")) expect(status[k], k).toBe(400)
  })
})
