import "fake-indexeddb/auto"
import { MAX_POST_BLOCKS, type Block, type PostDraft } from "@pocketpress/schema"
import { afterEach, describe, expect, it } from "vitest"
import { SyncEngine, type SyncApi } from "../src/local/engine.ts"
import { backoffDelay, classify, MAX_BACKOFF_MS, MAX_RETRY_AFTER_MS, parseRetryAfter, postProblem } from "../src/local/resilience.ts"
import { LocalStore } from "../src/local/store.ts"

const t = "2026-01-01T00:00:00.000Z"
const block = (id: string, text = "x"): Block => ({ id, type: "paragraph", rev: 0, activeId: `${id}_v`, variants: [{ id: `${id}_v`, content: [{ text }], source: "human", createdAt: t }] })
/** What the Effect HTTP client throws for a status the API doesn't declare. */
const httpError = (status: number, headers: Record<string, string> = {}) => ({ _tag: "HttpClientError", reason: { _tag: "DecodeError", response: { status, headers } } })

describe("classify", () => {
  it("treats 4xx as refused for this item, except 'later' statuses", () => {
    for (const s of [400, 401, 403, 404, 409, 413, 422, 451]) expect(classify(httpError(s)).kind, String(s)).toBe("refused")
    for (const s of [408, 425, 429, 500, 502, 503, 504]) expect(classify(httpError(s)).kind, String(s)).toBe("retry")
  })
  it("reads Retry-After (seconds or a date) and caps it", () => {
    expect(classify(httpError(429, { "retry-after": "7" }))).toEqual({ kind: "retry", afterMs: 7000 })
    expect(classify(httpError(503, { "retry-after": "999999" }))).toEqual({ kind: "retry", afterMs: MAX_RETRY_AFTER_MS })
    expect(parseRetryAfter(new Date(Date.now() + 10_000).toUTCString(), Date.now())).toBeGreaterThan(7000)
    expect(parseRetryAfter("soon")).toBeUndefined()
  })
  it("sorts the other failures", () => {
    expect(classify(new TypeError("Failed to fetch")).kind).toBe("retry")
    expect(classify({ _tag: "SchemaError" }).kind).toBe("garbage")
    expect(classify({ _tag: "PostQuotaExceeded", limit: 5 }).kind).toBe("refused")
    expect(classify({ _tag: "RateLimited", retryAfterSeconds: 30 })).toEqual({ kind: "retry", afterMs: 30_000 })
    expect(classify({ _tag: "Unauthorized" }).kind).toBe("retry")
    expect(classify(Object.assign(new Error("full"), { name: "QuotaExceededError" })).kind).toBe("storageFull")
  })
})

describe("backoffDelay", () => {
  it("doubles, stays under the cap, and is spread by jitter", () => {
    expect(backoffDelay(1, () => 0)).toBe(1000)
    expect(backoffDelay(1, () => 1)).toBe(2000)
    expect(backoffDelay(3, () => 1)).toBe(8000)
    expect(backoffDelay(40, () => 1)).toBe(MAX_BACKOFF_MS)
    expect(backoffDelay(40, () => 0)).toBe(MAX_BACKOFF_MS / 2)
    const spread = new Set(Array.from({ length: 50 }, () => backoffDelay(6)))
    expect(spread.size).toBeGreaterThan(20)
  })
})

describe("postProblem", () => {
  it("accepts ordinary posts and refuses hostile ones, fast", () => {
    expect(postProblem({ title: "Hi", blocks: [block("a")] })).toBeNull()
    expect(postProblem({ title: "x".repeat(5000), blocks: [] })).not.toBeNull()
    expect(postProblem({ title: "ok", blocks: Array.from({ length: MAX_POST_BLOCKS + 1 }, (_, i) => block(`b${i}`)) })).not.toBeNull()
    expect(postProblem({ title: "ok", blocks: [block("a", "x".repeat(2_100_000))] })).not.toBeNull()
    expect(postProblem({ title: "ok", blocks: [block("a"), block("a")] })).not.toBeNull()
    expect(postProblem({ title: "ok", blocks: [{ id: "a" }] })).not.toBeNull()
    expect(postProblem({ title: "ok", blocks: [null] })).not.toBeNull()
    expect(postProblem({ title: 5, blocks: [] })).not.toBeNull()
    const many = Array.from({ length: MAX_POST_BLOCKS }, (_, i) => block(`b${i}`, "word ".repeat(50)))
    const t0 = performance.now()
    expect(postProblem({ title: "ok", blocks: many })).toBeNull()
    expect(performance.now() - t0).toBeLessThan(50)
  })
})

let n = 0
const opened: Array<LocalStore> = []
afterEach(() => void opened.splice(0).forEach((s) => s.close()))

/** A tiny server: posts by id, with switches for the failures under test. */
const fakeApi = () => {
  const posts = new Map<string, PostDraft>()
  const calls = { status: 0, sync: new Map<string, number>(), get: new Map<string, number>() }
  const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1)
  const hooks = { status: undefined as undefined | (() => unknown), sync: undefined as undefined | ((id: string) => unknown), get: undefined as undefined | ((id: string) => unknown) }
  const api: SyncApi = {
    status: async () => {
      calls.status++
      const e = hooks.status?.()
      if (e) throw e
      return { storage: "postgres" as never, startedAt: "e1" } as never
    },
    listPosts: async () => [...posts.values()].map((p) => ({ postId: p.postId, title: p.title, excerpt: "", version: p.version, updatedAt: t, tags: [], archived: false }) as never),
    getPost: async (id) => {
      bump(calls.get, id)
      const e = hooks.get?.(id)
      if (e) throw e
      return posts.get(id) ?? null
    },
    sync: async (id, req) => {
      bump(calls.sync, id)
      const e = hooks.sync?.(id)
      if (e) throw e
      const blocks = (req.ops ?? []).map((o) => ({ ...o.block, rev: 1 }))
      posts.set(id, { postId: id, title: req.title ?? "", blocks, version: 1, updatedAt: t, tags: [], archived: false } as never)
      return { results: (req.ops ?? []).map((o) => ({ opId: o.opId, status: "Accepted", block: { ...o.block, rev: 1 } })), post: { postId: id, version: 1 } } as never
    },
    removePost: async () => {},
    listFragments: async () => [],
    saveFragment: async () => { throw new Error("unused") },
    removeFragment: async () => {}
  }
  return { api, posts, calls, hooks }
}
const setup = async () => {
  const store = await LocalStore.open(`abuse${++n}`)
  opened.push(store)
  const s = fakeApi()
  const engine = new SyncEngine(store, s.api)
  return { store, engine, ...s }
}

describe("SyncEngine under abuse", () => {
  it("a post the server refuses for good is sent once, doesn't hold back the others, and isn't a failed sync", async () => {
    const { store, engine, hooks, calls, posts } = await setup()
    const bad = await store.create("Poison", [block("a", "x")])
    const good = await store.create("Fine", [block("b", "y")])
    hooks.sync = (id) => (id === bad ? httpError(413) : undefined)
    await engine.syncNow()
    expect(posts.has(good)).toBe(true)
    expect(engine.status.connection).toBe("online")
    expect(engine.status.refused).toBe(1)
    for (let i = 0; i < 5; i++) await engine.syncNow()
    expect(calls.sync.get(bad)).toBe(1) // not retried while unchanged
    // Edited: gets one more try.
    await store.saveEdit(bad, "Poison", [block("a", "changed")])
    await engine.syncNow()
    expect(calls.sync.get(bad)).toBe(2)
    engine.dispose()
  })

  it("a post the server sends back unreadable or too big doesn't stop the rest from syncing", async () => {
    const { store, engine, hooks, posts } = await setup()
    posts.set("p_garbage", { postId: "p_garbage", title: "g", blocks: [block("a")], version: 1, updatedAt: t, tags: [], archived: false } as never)
    posts.set("p_huge", { postId: "p_huge", title: "h", blocks: [block("a", "x".repeat(2_500_000))], version: 1, updatedAt: t, tags: [], archived: false } as never)
    hooks.get = (id) => (id === "p_garbage" ? { _tag: "SchemaError" } : undefined)
    const mine = await store.create("Mine", [block("m")])
    await engine.syncNow()
    expect(engine.status.connection).toBe("online")
    expect(posts.has(mine)).toBe(true)
    expect(await store.getAny("p_huge")).toBeUndefined()
    expect(await store.getAny("p_garbage")).toBeUndefined()
    expect(engine.status.refused).toBe(2)
    engine.dispose()
  })

  it("obeys Retry-After: automatic syncs wait, an explicit one still goes", async () => {
    const { store, engine, hooks, calls } = await setup()
    await store.create("x", [block("a")])
    hooks.status = () => httpError(429, { "retry-after": "600" })
    await engine.syncNow()
    expect(engine.status.connection).toBe("offline")
    expect(calls.status).toBe(1)
    engine.kick()
    await new Promise((r) => setTimeout(r, 80))
    expect(calls.status).toBe(1)
    hooks.status = undefined
    await engine.syncNow()
    expect(calls.status).toBe(2)
    expect(engine.status.connection).toBe("online")
    engine.dispose()
  })

  it("a server that is down doesn't get a request per edit", async () => {
    const { store, engine, hooks, calls } = await setup()
    const id = await store.create("x", [block("a")])
    hooks.status = () => httpError(503)
    await engine.syncNow()
    for (let i = 0; i < 40; i++) {
      await store.saveEdit(id, "x", [block("a", `edit ${i}`)])
      engine.kick()
    }
    await new Promise((r) => setTimeout(r, 120))
    expect(calls.status).toBe(1)
    engine.dispose()
  })

  it("rapid edits coalesce into very few syncs", async () => {
    const { store, engine, calls } = await setup()
    const id = await store.create("x", [block("a")])
    await engine.syncNow()
    for (let i = 0; i < 50; i++) {
      await store.saveEdit(id, "x", [block("a", `edit ${i}`)])
      engine.kick()
    }
    await new Promise((r) => setTimeout(r, 1500))
    expect(calls.sync.get(id)!).toBeLessThanOrEqual(3)
    engine.dispose()
  })
})
