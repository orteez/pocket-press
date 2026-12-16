import type { Block } from "@pocketpress/schema"
import { Effect, Layer, Option } from "effect"
import { describe, expect, it } from "vitest"
import { Accounts } from "../src/Accounts.ts"
import { moderationPg } from "../src/Moderation.ts"
import { accountsPg } from "../src/AccountsPg.ts"
import { Db, layerFromUrl } from "../src/Db.ts"
import { FragmentStore } from "../src/FragmentStore.ts"
import { fragmentStorePg } from "../src/FragmentStorePg.ts"
import { PostStore } from "../src/PostStore.ts"
import { postStorePg } from "../src/PostStorePg.ts"
import { Publishing } from "../src/Publishing.ts"
import { publishingPg } from "../src/PublishingPg.ts"

const url = process.env.TEST_DATABASE_URL

/** What only a real database can show: data outlives the process, and concurrent writers don't break each other. Needs TEST_DATABASE_URL. */
describe.skipIf(!url)("Postgres", () => {
  const all = () => Layer.mergeAll(postStorePg, fragmentStorePg, publishingPg, accountsPg, moderationPg).pipe(Layer.provide(layerFromUrl(url!, { max: 4 })))
  /** A fresh "process" against the same database: a new pool, and migrations run again. */
  const boot = <A, E>(f: Effect.Effect<A, E, PostStore | FragmentStore | Publishing | Accounts | Db>) =>
    Effect.runPromise(f.pipe(Effect.provide(Layer.mergeAll(all(), layerFromUrl(url!, { max: 2 })))) as Effect.Effect<A, E>)

  const t = "2026-01-01T00:00:00.000Z"
  const block = (id: string, text: string): Block => ({
    id, type: "paragraph", rev: 0, activeId: `${id}_v`, variants: [{ id: `${id}_v`, content: [{ text }], source: "human", createdAt: t }]
  })
  const U = `restart_${Date.now()}`

  it("keeps posts, inbox, blog and accounts across a restart", async () => {
    await boot(Effect.gen(function* () {
      const posts = yield* PostStore
      const frags = yield* FragmentStore
      const publishing = yield* Publishing
      const accounts = yield* Accounts
      yield* posts.sync(U, `${U}_p1`, { title: "Kept", order: ["b1"], ops: [{ opId: "o1", blockId: "b1", baseRev: 0, block: block("b1", "still here") }] })
      yield* frags.save(U, `${U}_f1`, { text: "an idea", createdAt: t, updatedAt: t } as never)
      yield* publishing.saveBlog(U, { handle: `h${Date.now()}`, title: "Blog", description: "d", themeId: null } as never)
      const token = yield* accounts.createSignInToken(`${U}@example.com`, "long enough password")
      yield* accounts.signIn(token, "long enough password")
    }))
    await boot(Effect.gen(function* () {
      const posts = yield* PostStore
      const frags = yield* FragmentStore
      const publishing = yield* Publishing
      const accounts = yield* Accounts
      const post = Option.getOrThrow(yield* posts.get(U, `${U}_p1`))
      expect(post.title).toBe("Kept")
      expect(post.blocks[0]!.variants[0]!.content[0]!.text).toBe("still here")
      expect((yield* frags.list(U)).map((f) => f.fragmentId)).toEqual([`${U}_f1`])
      expect(Option.isSome(yield* publishing.getBlog(U))).toBe(true)
      // The password set at sign-up still works.
      const again = yield* accounts.signInWithPassword(`${U}@example.com`, "long enough password")
      expect(again.user.email).toBe(`${U}@example.com`)
    }))
  })

  it("remembers the newest ops, not the shortest ids, once a post has seen more than 1000", async () => {
    const owner = `seen_${Date.now()}`
    const post = `${owner}_p`
    const op = (id: string) => ({ opId: id, blockId: `b_${id}`, baseRev: 0, block: block(`b_${id}`, id) })
    const out = await boot(Effect.gen(function* () {
      const posts = yield* PostStore
      const sync = (ids: ReadonlyArray<string>) => posts.sync(owner, post, { title: "Busy", ops: ids.map(op) })
      const ids = Array.from({ length: 999 }, (_, i) => `o${String(i).padStart(4, "0")}`)
      yield* sync(ids.slice(0, 500))
      yield* sync(ids.slice(500))
      // A short id (jsonb sorts object keys by length) arrives last but one.
      const first = yield* sync(["x"])
      yield* sync(["o9999"])
      const retry = yield* sync(["x"])
      return { first: first.results[0], retry: retry.results[0] }
    }))
    expect(out.retry).toEqual(out.first)
  })

  it("survives a burst of syncs for one writer without losing or duplicating anything", async () => {
    const owner = `burst_${Date.now()}`
    const out = await boot(Effect.gen(function* () {
      const posts = yield* PostStore
      yield* Effect.all(
        Array.from({ length: 12 }, (_, i) =>
          posts.sync(owner, `${owner}_p${i}`, { title: "Same title", order: [`b${i}`], ops: [{ opId: `o${i}`, blockId: `b${i}`, baseRev: 0, block: block(`b${i}`, `n${i}`) }] })),
        { concurrency: "unbounded" }
      )
      return (yield* posts.list(owner)).map((p) => p.slug)
    }))
    expect(out).toHaveLength(12)
    expect(new Set(out).size).toBe(12)
  })

  it("one sign-in link can only be used once, even used at the same moment", async () => {
    const email = `race_${Date.now()}@example.com`
    const outcomes = await boot(Effect.gen(function* () {
      const accounts = yield* Accounts
      const token = yield* accounts.createSignInToken(email)
      return yield* Effect.all(Array.from({ length: 4 }, () => Effect.result(accounts.signIn(token))), { concurrency: "unbounded" })
    }))
    expect(outcomes.filter((o) => o._tag === "Success")).toHaveLength(1)
  })
})
