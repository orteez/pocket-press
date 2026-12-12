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

const run = <A>(f: (s: typeof PostStore.Service) => Effect.Effect<A>) =>
  Effect.runPromise(Effect.flatMap(Effect.gen(function* () { return yield* PostStore }), f).pipe(Effect.provide(PostStore.layerMemory)))

describe("in-memory PostStore", () => {
  it("reports itself as memory and starts empty", async () => {
    const [kind, post] = await run((s) => Effect.all([Effect.succeed(s.kind), s.get("p")]))
    expect(kind).toBe("memory")
    expect(Option.isNone(post)).toBe(true)
  })

  it("accepts, then keeps both versions when a stale device writes", async () => {
    const results = await run((s) => Effect.gen(function* () {
      const a = yield* s.sync("p", { order: ["b1"], ops: [op("o1", block("b1", "laptop"), 0)] })
      const b = yield* s.sync("p", { order: ["b1"], ops: [op("o2", block("b1", "phone"), 0)] })
      const post = yield* s.get("p")
      return { a, b, post }
    }))
    expect(results.a[0]!.status).toBe("Accepted")
    expect(results.b[0]!.status).toBe("Conflict")
    const stored = Option.getOrThrow(results.post).blocks[0]!
    expect(stored.conflict).toBe(true)
    expect(stored.variants.map((v) => v.content[0]!.text)).toEqual(["laptop", "phone"])
  })

  it("returns the first result when an op is retried", async () => {
    const req: SyncRequest = { order: ["b1"], ops: [op("o1", block("b1", "x"), 0)] }
    const [first, retry] = await run((s) => Effect.all([s.sync("p", req), s.sync("p", req)]))
    expect(retry).toEqual(first)
  })

  it("follows the client's order and drops blocks it no longer lists", async () => {
    const post = await run((s) => Effect.gen(function* () {
      yield* s.sync("p", { order: ["a", "b"], ops: [op("1", block("a", "A"), 0), op("2", block("b", "B"), 0)] })
      yield* s.sync("p", { order: ["b"], ops: [] })
      return yield* s.get("p")
    }))
    expect(Option.getOrThrow(post).blocks.map((b) => b.id)).toEqual(["b"])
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
