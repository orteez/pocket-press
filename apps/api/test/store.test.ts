import type { Block, SyncRequest } from "@pocketpress/schema"
import { ConfigProvider, Effect, Exit, Layer, Option } from "effect"
import { describe, expect, it } from "vitest"
import { PostStore } from "../src/PostStore.ts"

const t = "2026-01-01T00:00:00.000Z"
const block = (id: string, text: string, rev = 0): Block => ({
  id, type: "paragraph", rev, activeId: `${id}_v`,
  variants: [{ id: `${id}_v`, content: [{ text }], source: "human", createdAt: t }]
})
const op = (opId: string, b: Block, baseRev: number) => ({ opId, blockId: b.id, baseRev, block: b })

const U = "u1"
const run = <A, E>(f: (s: typeof PostStore.Service) => Effect.Effect<A, E>) =>
  Effect.runPromise(Effect.flatMap(Effect.gen(function* () { return yield* PostStore }), f).pipe(Effect.provide(PostStore.layerMemory)))

describe("in-memory PostStore", () => {
  it("reports itself as memory and starts empty", async () => {
    const [kind, post] = await run((s) => Effect.all([Effect.succeed(s.kind), s.get(U, "p")]))
    expect(kind).toBe("memory")
    expect(Option.isNone(post)).toBe(true)
  })

  it("accepts, then keeps both versions when a stale device writes", async () => {
    const results = await run((s) => Effect.gen(function* () {
      const a = yield* s.sync(U, "p", { order: ["b1"], ops: [op("o1", block("b1", "laptop"), 0)] })
      const b = yield* s.sync(U, "p", { order: ["b1"], ops: [op("o2", block("b1", "phone"), 0)] })
      const post = yield* s.get(U, "p")
      return { a, b, post }
    }))
    expect(results.a.results[0]!.status).toBe("Accepted")
    expect(results.b.results[0]!.status).toBe("Conflict")
    const stored = Option.getOrThrow(results.post).blocks[0]!
    expect(stored.conflict).toBe(true)
    expect(stored.variants.map((v) => v.content[0]!.text)).toEqual(["laptop", "phone"])
  })

  it("returns the first result when an op is retried", async () => {
    const req: SyncRequest = { order: ["b1"], ops: [op("o1", block("b1", "x"), 0)] }
    const [first, retry] = await run((s) => Effect.all([s.sync(U, "p", req), s.sync(U, "p", req)]))
    expect(retry).toEqual(first)
  })

  it("follows the client's order and drops blocks it no longer lists", async () => {
    const post = await run((s) => Effect.gen(function* () {
      yield* s.sync(U, "p", { order: ["a", "b"], ops: [op("1", block("a", "A"), 0), op("2", block("b", "B"), 0)] })
      yield* s.sync(U, "p", { order: ["b"], ops: [] })
      return yield* s.get(U, "p")
    }))
    expect(Option.getOrThrow(post).blocks.map((b) => b.id)).toEqual(["b"])
  })
})

describe("post metadata", () => {
  it("creates a post on first sync with its title, slug and excerpt", async () => {
    const { post } = await run((s) => s.sync(U, "p", { title: "Café notes: part 1!", order: ["b1"], ops: [op("o1", block("b1", "First words."), 0)] }))
    expect(post).toMatchObject({ postId: "p", title: "Café notes: part 1!", slug: "cafe-notes-part-1", excerpt: "First words." })
  })

  it("keeps slugs unique and follows title changes", async () => {
    const slugs = await run((s) => Effect.gen(function* () {
      const a = yield* s.sync(U, "a", { title: "Hello", order: [], ops: [] })
      const b = yield* s.sync(U, "b", { title: "Hello", order: [], ops: [] })
      const a2 = yield* s.sync(U, "a", { title: "Goodbye", order: [], ops: [] })
      const c = yield* s.sync(U, "c", { title: "", order: [], ops: [] })
      return [a.post.slug, b.post.slug, a2.post.slug, c.post.slug]
    }))
    expect(slugs).toEqual(["hello", "hello-2", "goodbye", "untitled"])
  })

  it("lists newest first and deletes", async () => {
    const [before, after] = await run((s) => Effect.gen(function* () {
      yield* s.sync(U, "old", { title: "Old", order: [], ops: [] })
      yield* Effect.sleep("5 millis")
      yield* s.sync(U, "new", { title: "New", order: [], ops: [] })
      const before = yield* s.list(U)
      yield* s.remove(U, "old")
      yield* s.remove(U, "missing")
      return [before.map((p) => p.postId), (yield* s.list(U)).map((p) => p.postId)]
    }))
    expect(before).toEqual(["new", "old"])
    expect(after).toEqual(["new"])
  })

  it("only moves updatedAt when something changed", async () => {
    const [first, second] = await run((s) => Effect.gen(function* () {
      const a = yield* s.sync(U, "p", { title: "T", order: ["b1"], ops: [op("o1", block("b1", "x"), 0)] })
      yield* Effect.sleep("5 millis")
      const b = yield* s.sync(U, "p", { title: "T", order: ["b1"], ops: [] })
      return [a.post.updatedAt, b.post.updatedAt]
    }))
    expect(second).toBe(first)
  })
})

describe("owners", () => {
  it("keeps each writer's posts to themselves", async () => {
    const out = await run((s) => Effect.gen(function* () {
      yield* s.sync("u1", "mine", { title: "Hello", order: [], ops: [] })
      yield* s.sync("u2", "theirs", { title: "Hello", order: [], ops: [] })
      const steal = yield* Effect.flip(s.sync("u2", "mine", { title: "Taken", order: [], ops: [] }))
      yield* s.remove("u2", "mine")
      return {
        u1: (yield* s.list("u1")).map((p) => [p.postId, p.title, p.slug]),
        u2: (yield* s.list("u2")).map((p) => [p.postId, p.slug]),
        peek: Option.isNone(yield* s.get("u2", "mine")),
        steal: steal._tag
      }
    }))
    expect(out.u1).toEqual([["mine", "Hello", "hello"]])
    // Slugs are per writer: both get "hello".
    expect(out.u2).toEqual([["theirs", "hello"]])
    expect(out.peek).toBe(true)
    expect(out.steal).toBe("PostNotFound")
  })
})

describe("PostStore.layerFromEnv", () => {
  const build = (env: Record<string, string>) =>
    Effect.runPromiseExit(
      Effect.gen(function* () { return yield* PostStore }).pipe(
        Effect.map((s) => s.kind),
        Effect.provide(PostStore.layerFromEnv.pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env })))))
      )
    )

  it("uses memory without DATABASE_URL", async () => {
    expect(await build({})).toEqual(Exit.succeed("memory"))
  })

  it("refuses to start with DATABASE_URL until Postgres is implemented", async () => {
    expect(Exit.isFailure(await build({ DATABASE_URL: "postgres://localhost/db" }))).toBe(true)
  })
})

describe("PostStore.updateBlocks", () => {
  it("writes when the base rev matches and refuses a stale one without a conflict version", async () => {
    const out = await run((s) => Effect.gen(function* () {
      yield* s.sync(U, "p", { order: ["b1"], ops: [op("o1", block("b1", "human"), 0)] })
      const ok = yield* s.updateBlocks(U, "p", [op("m1", block("b1", "ai", 1), 1)])
      const stale = yield* Effect.exit(s.updateBlocks(U, "p", [op("m2", block("b1", "late"), 1)]))
      const post = yield* s.get(U, "p")
      return { ok, stale, post }
    }))
    expect(out.ok.results[0]!.status).toBe("Accepted")
    expect(Exit.isFailure(out.stale)).toBe(true)
    const stored = Option.getOrThrow(out.post).blocks[0]!
    expect(stored.conflict).toBeFalsy()
    expect(stored.variants.map((v) => v.content[0]!.text)).toEqual(["ai"])
  })
})
