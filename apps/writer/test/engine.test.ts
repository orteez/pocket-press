import "fake-indexeddb/auto"
import { MAX_OPS_PER_SYNC, PostNotFound, type Block, type PostDraft } from "@pocketpress/schema"
import { Effect, Layer, ManagedRuntime, Option } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import { FragmentStore } from "../../api/src/FragmentStore.ts"
import { PostStore } from "../../api/src/PostStore.ts"
import { SyncEngine, type SyncApi } from "../src/local/engine.ts"
import { canonical, hasUnsyncedChanges, LocalStore, neverSynced } from "../src/local/store.ts"

const t = "2026-01-01T00:00:00.000Z"
const block = (id: string, text: string): Block => ({
  id, type: "paragraph", rev: 0, activeId: `${id}_v`,
  variants: [{ id: `${id}_v`, content: [{ text }], source: "human", createdAt: t }]
})
const edit = (b: Block, text: string): Block => ({ ...b, variants: b.variants.map((v) => (v.id === b.activeId ? { ...v, content: [{ text }] } : v)) })
const texts = (blocks: ReadonlyArray<Block>) => blocks.map((b) => b.variants.map((v) => v.content.map((r) => r.text).join("")).join("|"))

/** The real in-memory server store behind a SyncApi, with an off switch and a restart. */
class FakeServer {
  private runtime = ManagedRuntime.make(Layer.mergeAll(PostStore.layerMemory, FragmentStore.layerMemory))
  epoch = "e1"
  offline = false
  calls: Array<string> = []
  private run<A, E>(f: (s: typeof PostStore.Service) => Effect.Effect<A, E>): Promise<A> {
    if (this.offline) return Promise.reject(new TypeError("Failed to fetch"))
    return this.runtime.runPromise(Effect.flatMap(Effect.gen(function* () { return yield* PostStore }), f))
  }
  private runF<A>(f: (s: typeof FragmentStore.Service) => Effect.Effect<A>): Promise<A> {
    if (this.offline) return Promise.reject(new TypeError("Failed to fetch"))
    return this.runtime.runPromise(Effect.flatMap(Effect.gen(function* () { return yield* FragmentStore }), f))
  }
  fragments(owner = "u1") {
    return this.runF((s) => s.list(owner))
  }
  /** Another device saves a fragment straight to the server. */
  writeFragment(id: string, text: string, updatedAt: string, usedIn: string | null = null) {
    return this.runF((s) => s.save("u1", id, { text, createdAt: t, updatedAt, usedIn }))
  }
  removeFragment(id: string) {
    return this.runF((s) => s.remove("u1", id))
  }
  restart() {
    void this.runtime.dispose()
    this.runtime = ManagedRuntime.make(Layer.mergeAll(PostStore.layerMemory, FragmentStore.layerMemory))
    this.epoch = `e${Number(this.epoch.slice(1)) + 1}`
  }
  api(owner = "u1"): SyncApi {
    return {
      status: () => this.run(() => Effect.succeed({ storage: "memory" as const, startedAt: this.epoch })),
      listPosts: () => (this.calls.push("list"), this.run((s) => s.list(owner))),
      getPost: (id) => (this.calls.push(`get ${id}`), this.run((s) => Effect.map(s.get(owner, id), Option.getOrNull))),
      sync: (id, req) => (this.calls.push(`sync ${id}`), this.run((s) => s.sync(owner, id, req))),
      removePost: (id) => (this.calls.push(`remove ${id}`), this.run((s) => s.remove(owner, id))),
      listFragments: () => this.runF((s) => s.list(owner)),
      saveFragment: (id, payload) => (this.calls.push(`save fragment ${id}`), this.runF((s) => s.save(owner, id, payload))),
      removeFragment: (id) => this.runF((s) => s.remove(owner, id))
    }
  }
  get(id: string, owner = "u1"): Promise<PostDraft | null> {
    return this.run((s) => Effect.map(s.get(owner, id), Option.getOrNull))
  }
  /** Another device writes straight to the server. */
  write(id: string, req: Parameters<typeof PostStore.Service.sync>[2]) {
    return this.run((s) => s.sync("u1", id, req).pipe(Effect.catchTag("PostNotFound", (e: PostNotFound) => Effect.die(e))))
  }
}

let n = 0
const opened: Array<LocalStore> = []
const device = async (server: FakeServer, account = `acct${++n}`) => {
  const store = await LocalStore.open(account)
  opened.push(store)
  const engine = new SyncEngine(store, server.api())
  return { store, engine, account }
}
afterEach(() => {
  for (const s of opened.splice(0)) s.close()
})

describe("SyncEngine", () => {
  it("sends tags edited on this device, normalized", async () => {
    const server = new FakeServer()
    const { store, engine } = await device(server)
    const id = await store.create("Tagged", [block("a", "words")])
    await engine.syncNow()
    await store.saveTags(id, ["#Tea", "slow  mornings", "tea"])
    expect((await store.list())[0]).toMatchObject({ unsynced: true, tags: ["tea", "slow mornings"] })
    await engine.syncNow()
    expect((await server.get(id))!.tags).toEqual(["tea", "slow mornings"])
    expect((await store.list())[0]).toMatchObject({ unsynced: false })
  })

  it("takes tags changed elsewhere, unless they were changed here too", async () => {
    const server = new FakeServer()
    const { store, engine } = await device(server)
    const id = await store.create("Tagged", [block("a", "words")])
    await store.saveTags(id, ["one"])
    await engine.syncNow()
    await server.write(id, { tags: ["two"], ops: [] })
    await engine.syncNow()
    expect((await store.get(id))!.tags).toEqual(["two"])

    await server.write(id, { tags: ["server"], ops: [] })
    await store.saveTags(id, ["mine"])
    await engine.syncNow()
    expect((await store.get(id))!.tags).toEqual(["mine"])
    expect((await server.get(id))!.tags).toEqual(["mine"])
  })

  it("uploads a long post in batches the server accepts", async () => {
    const server = new FakeServer()
    const { store } = await device(server)
    const real = server.api()
    // Like the real endpoint: a request over the cap is rejected outright.
    const api: SyncApi = { ...real, sync: (id, req) => (req.ops.length > MAX_OPS_PER_SYNC ? Promise.reject(new Error("400")) : real.sync(id, req)) }
    const engine = new SyncEngine(store, api)
    const blocks = Array.from({ length: MAX_OPS_PER_SYNC * 2 + 7 }, (_, i) => block(`b${i}`, `line ${i}`))
    const id = await store.create("Long", blocks)
    await engine.syncNow()
    expect(engine.status.connection).toBe("online")
    expect((await server.get(id))!.blocks).toHaveLength(blocks.length)
    expect((await server.get(id))!.blocks.map((b) => b.id)).toEqual(blocks.map((b) => b.id))
    expect((await store.list())[0]).toMatchObject({ unsynced: false })
    // Edit one block at each end: still fine, and nothing is left over.
    const rec = (await store.get(id))!
    await store.saveEdit(id, "Long", rec.blocks.map((b, i) => (i === 0 || i === blocks.length - 1 ? edit(b, "changed") : b)))
    await engine.syncNow()
    expect(texts((await server.get(id))!.blocks).filter((x) => x === "changed")).toHaveLength(2)
    expect((await store.list())[0]).toMatchObject({ unsynced: false })
  })

  it("a post deleted while its first upload is under way is deleted on the server too", async () => {
    const server = new FakeServer()
    const { store } = await device(server)
    const real = server.api()
    const id = await store.create("Oops", [block("a", "words")])
    const api: SyncApi = { ...real, sync: async (pid, req) => { const r = await real.sync(pid, req); await store.remove(id); return r } }
    const engine = new SyncEngine(store, api)
    await engine.syncNow()
    await engine.syncNow()
    expect(await server.get(id)).toBeNull()
    expect(await store.list()).toEqual([])
    expect(await store.all()).toEqual([])
  })

  it("a fragment deleted while its first upload is under way is deleted on the server too", async () => {
    const server = new FakeServer()
    const { store } = await device(server)
    const real = server.api()
    await store.saveFragment("f1", "a thought")
    const api: SyncApi = { ...real, saveFragment: async (fid, p) => { const r = await real.saveFragment(fid, p); await store.removeFragment("f1"); return r } }
    const engine = new SyncEngine(store, api)
    await engine.syncNow()
    await engine.syncNow()
    expect(await server.fragments()).toEqual([])
    expect(await store.fragments()).toEqual([])
    expect(await store.allFragments()).toEqual([])
  })

  it("one post the server refuses doesn't hold back the others", async () => {
    const server = new FakeServer()
    const { store } = await device(server)
    const real = server.api()
    const bad = await store.create("Bad", [block("a", "x")])
    const good = await store.create("Good", [block("b", "y")])
    await store.saveFragment("f1", "a thought")
    const api: SyncApi = { ...real, sync: (id, req) => (id === bad ? Promise.reject(new Error("400")) : real.sync(id, req)) }
    const engine = new SyncEngine(store, api)
    await engine.syncNow()
    expect(engine.status.connection).toBe("offline")
    engine.dispose()
    expect(texts((await server.get(good))!.blocks)).toEqual(["y"])
    expect(await server.fragments()).toHaveLength(1)
  })

  it("a post refused because the account is full is not retried in a backoff loop, and doesn't hold back the others", async () => {
    const server = new FakeServer()
    const { store } = await device(server)
    const real = server.api()
    const full = await store.create("Full", [block("a", "x")])
    const good = await store.create("Good", [block("b", "y")])
    let attempts = 0
    const refuse = Object.assign(new Error("Your account has reached its storage limit."), { refused: true })
    const api: SyncApi = { ...real, sync: (id, req) => (id === full ? (attempts++, Promise.reject(refuse)) : real.sync(id, req)) }
    const engine = new SyncEngine(store, api)
    await engine.syncNow()
    expect(engine.status.connection).toBe("online")
    expect(engine.status.refused).toBe(1)
    expect(engine.status.refusedReason).toBe("Your account has reached its storage limit.")
    expect(attempts).toBe(1)
    engine.dispose()
    expect(texts((await server.get(good))!.blocks)).toEqual(["y"])
  })

  it("marks slowDown when the server asks to slow down (429 / SlowDown) and clears it once online", async () => {
    const server = new FakeServer()
    const { store } = await device(server)
    const real = server.api()
    let throttled = true
    const api: SyncApi = {
      ...real,
      listPosts: () => (throttled ? Promise.reject({ _tag: "SlowDown", retryAfterSeconds: 2 }) : real.listPosts())
    }
    const engine = new SyncEngine(store, api)
    await engine.syncNow()
    expect(engine.status.connection).toBe("offline")
    expect(engine.status.slowDown).toBe(true)
    throttled = false
    await engine.syncNow()
    expect(engine.status.connection).toBe("online")
    expect(engine.status.slowDown).toBe(false)
    engine.dispose()
  })

  it("stops sending when the server asks to slow down, instead of trying every other post", async () => {
    const server = new FakeServer()
    const { store } = await device(server)
    const real = server.api()
    for (let i = 0; i < 10; i++) await store.create(`P${i}`, [block(`b${i}`, "x")])
    let sent = 0
    const api: SyncApi = { ...real, sync: (id, req) => (++sent > 3 ? Promise.reject({ _tag: "SlowDown", retryAfterSeconds: 30 }) : real.sync(id, req)) }
    const engine = new SyncEngine(store, api)
    await engine.syncNow()
    expect(sent).toBe(4)
    expect(engine.status.slowDown).toBe(true)
    expect((await store.list()).filter((e) => e.unsynced)).toHaveLength(7)
    engine.dispose()
  })

  it("many waiting posts go oldest first and at a steady pace, and the post being written goes ahead of them", async () => {
    const server = new FakeServer()
    const { store } = await device(server)
    const real = server.api()
    const at = (i: number) => new Date(Date.parse(t) + i * 1000).toISOString()
    await store.put(Array.from({ length: 60 }, (_, i) => ({ postId: `p${i}`, title: `P${i}`, blocks: [block(`b${i}`, "x")], updatedAt: at(59 - i), synced: neverSynced })))
    const mine = "p0" // the newest: it would go last
    const sent: Array<string> = []
    const times: Array<number> = []
    const engine: SyncEngine = new SyncEngine(store, {
      ...real,
      sync: async (id, req) => {
        sent.push(id)
        times.push(Date.now())
        if (sent.length === 5) {
          await store.saveEdit(mine, "P0", [block("b0", "typed meanwhile")])
          engine.kick(0, mine)
          await new Promise((r) => setTimeout(r, 1100)) // a kick waits at most a second
        }
        return real.sync(id, req)
      }
    })
    await engine.syncNow()
    expect(sent.slice(0, 20)).toEqual(Array.from({ length: 20 }, (_, i) => `p${59 - i}`))
    expect(sent[20]).toBe(mine)
    expect(sent).toHaveLength(60)
    // After a burst of 50, one every 150 ms.
    expect(times[59]! - times[50]!).toBeGreaterThanOrEqual(9 * 140)
    expect(texts((await server.get(mine))!.blocks)).toEqual(["typed meanwhile"])
    expect((await store.list()).filter((e) => e.unsynced)).toEqual([])
    engine.dispose()
  })

  it("uploads a new post, then has nothing left to send", async () => {
    const server = new FakeServer()
    const { store, engine } = await device(server)
    const id = await store.create("Hello", [block("a", "first words")])
    expect((await store.list())[0]).toMatchObject({ unsynced: true, local: true })
    await engine.syncNow()
    expect(engine.status.connection).toBe("online")
    expect(texts((await server.get(id))!.blocks)).toEqual(["first words"])
    expect((await store.list())[0]).toMatchObject({ unsynced: false, local: false })
  })

  it("downloads every post, so they open offline", async () => {
    const server = new FakeServer()
    await server.write("p1", { title: "From the laptop", order: ["a"], ops: [{ opId: "o", blockId: "a", baseRev: 0, block: block("a", "x") }] })
    const { store, engine } = await device(server)
    await engine.syncNow()
    server.offline = true
    expect((await store.get("p1"))?.title).toBe("From the laptop")
  })

  it("keeps changes across closing the app and sends them later", async () => {
    const server = new FakeServer()
    const first = await device(server)
    const id = await first.store.create("Draft", [block("a", "v1")])
    await first.engine.syncNow()
    server.offline = true
    const rec = (await first.store.get(id))!
    await first.store.saveEdit(id, "Draft", [edit(rec.blocks[0]!, "v2 written offline")])
    await first.engine.syncNow()
    expect(first.engine.status.connection).toBe("offline")
    first.engine.dispose()
    first.store.close()

    // "Reopen the app": a new store on the same database, a new engine.
    const store = await LocalStore.open(first.account)
    opened.push(store)
    server.offline = false
    await new SyncEngine(store, server.api()).syncNow()
    expect(texts((await server.get(id))!.blocks)).toEqual(["v2 written offline"])
  })

  it("takes other devices' changes to other blocks without a conflict", async () => {
    const server = new FakeServer()
    const { store, engine } = await device(server)
    const id = await store.create("T", [block("a", "A"), block("b", "B")])
    await engine.syncNow()
    const onServer = (await server.get(id))!
    await server.write(id, { order: ["a", "b"], ops: [{ opId: "x", blockId: "b", baseRev: onServer.blocks[1]!.rev, block: edit(onServer.blocks[1]!, "B from phone 2") }] })
    const rec = (await store.get(id))!
    await store.saveEdit(id, "T", [edit(rec.blocks[0]!, "A here"), rec.blocks[1]!])
    await engine.syncNow()
    const local = (await store.get(id))!
    expect(texts(local.blocks)).toEqual(["A here", "B from phone 2"])
    expect(texts((await server.get(id))!.blocks)).toEqual(["A here", "B from phone 2"])
    expect(local.blocks.some((b) => b.conflict)).toBe(false)
    expect(hasUnsyncedChanges(local)).toBe(false)
  })

  it("keeps both texts when two devices edit the same block", async () => {
    const server = new FakeServer()
    const { store, engine } = await device(server)
    const id = await store.create("T", [block("a", "A")])
    await engine.syncNow()
    const s = (await server.get(id))!.blocks[0]!
    await server.write(id, { order: ["a"], ops: [{ opId: "x", blockId: "a", baseRev: s.rev, block: edit(s, "theirs") }] })
    const rec = (await store.get(id))!
    await store.saveEdit(id, "T", [edit(rec.blocks[0]!, "mine")])
    await engine.syncNow()
    const local = (await store.get(id))!.blocks[0]!
    expect(texts([local])).toEqual(["theirs|mine"])
    expect(local.conflict).toBe(true)
    expect(canonical((await server.get(id))!.blocks[0]!)).toBe(canonical(local))
  })

  it("merges an edit saved from a stale view instead of overwriting the sync", async () => {
    const server = new FakeServer()
    const { store, engine } = await device(server)
    const id = await store.create("T", [block("a", "A"), block("b", "B")])
    await engine.syncNow()
    // The editor opened the post here...
    const view = (await store.get(id))!
    // ...another phone changes both blocks, and this phone syncs it in...
    const s = (await server.get(id))!.blocks
    await server.write(id, {
      order: ["a", "b"],
      ops: [
        { opId: "x1", blockId: "a", baseRev: s[0]!.rev, block: edit(s[0]!, "A theirs") },
        { opId: "x2", blockId: "b", baseRev: s[1]!.rev, block: edit(s[1]!, "B theirs") }
      ]
    })
    await engine.syncNow()
    // ...while the writer was typing into block a from the old view.
    await store.saveEdit(id, "T", [edit(view.blocks[0]!, "A mine"), view.blocks[1]!], view)
    const local = (await store.get(id))!
    expect(texts(local.blocks)).toEqual(["A theirs|A mine", "B theirs"])
    await engine.syncNow()
    expect(texts((await server.get(id))!.blocks)).toEqual(["A theirs|A mine", "B theirs"])
  })

  it("saveEdit without a store change underneath just writes", async () => {
    const server = new FakeServer()
    const { store } = await device(server)
    const id = await store.create("T", [block("a", "A")])
    const view = (await store.get(id))!
    await store.saveEdit(id, "New title", [edit(view.blocks[0]!, "A2")], view)
    expect(texts((await store.get(id))!.blocks)).toEqual(["A2"])
    expect((await store.get(id))!.title).toBe("New title")
  })

  it("re-uploads after a test-mode server restart", async () => {
    const server = new FakeServer()
    const { store, engine } = await device(server)
    const id = await store.create("Kept", [block("a", "A"), block("b", "B")])
    await engine.syncNow()
    server.restart()
    expect(await server.get(id)).toBeNull()
    await engine.syncNow()
    const back = (await server.get(id))!
    expect(back.title).toBe("Kept")
    expect(texts(back.blocks)).toEqual(["A", "B"])
  })

  it("deletes: here first, then on the server, retried while offline", async () => {
    const server = new FakeServer()
    const { store, engine } = await device(server)
    const id = await store.create("Gone", [block("a", "A")])
    await engine.syncNow()
    server.offline = true
    await store.remove(id)
    expect(await store.list()).toEqual([])
    await engine.syncNow()
    server.offline = false
    await engine.syncNow()
    expect(await server.get(id)).toBeNull()
    expect(await store.all()).toEqual([])
  })

  it("drops a post deleted on another device, unless it was edited here", async () => {
    const server = new FakeServer()
    const { store, engine } = await device(server)
    const a = await store.create("A", [block("a", "A")])
    const b = await store.create("B", [block("b", "B")])
    await engine.syncNow()
    await server.api().removePost(a)
    await server.api().removePost(b)
    const rb = (await store.get(b))!
    await store.saveEdit(b, "B", [edit(rb.blocks[0]!, "B edited")])
    await engine.syncNow()
    expect(await store.get(a)).toBeUndefined()
    expect((await store.get(b))?.title).toBe("B")
    await engine.syncNow()
    expect(texts((await server.get(b))!.blocks)).toEqual(["B edited"])
  })

  it("only fetches posts that changed", async () => {
    const server = new FakeServer()
    const { store, engine } = await device(server)
    await store.create("A", [block("a", "A")])
    await engine.syncNow()
    await engine.syncNow()
    server.calls = []
    await engine.syncNow()
    expect(server.calls).toEqual(["list"])
  })

  it("does not download its own push again", async () => {
    const server = new FakeServer()
    const { store, engine } = await device(server)
    const id = await store.create("A", [block("a", "A")])
    await engine.syncNow()
    const rec = (await store.get(id))!
    await store.saveEdit(id, "A", [edit(rec.blocks[0]!, "A2")])
    server.calls = []
    await engine.syncNow()
    expect(server.calls.filter((c) => c.startsWith("get"))).toEqual([])
  })

  it("still downloads a post another device changed before this push landed", async () => {
    const server = new FakeServer()
    const { store, engine } = await device(server)
    const id = await store.create("T", [block("a", "A"), block("b", "B")])
    await engine.syncNow()
    const onServer = (await server.get(id))!
    await server.write(id, { order: ["a", "b"], ops: [{ opId: "x", blockId: "b", baseRev: onServer.blocks[1]!.rev, block: edit(onServer.blocks[1]!, "B elsewhere") }] })
    const rec = (await store.get(id))!
    await store.saveEdit(id, "T", [edit(rec.blocks[0]!, "A here"), rec.blocks[1]!])
    await engine.syncNow()
    expect(texts((await store.get(id))!.blocks)).toEqual(["A here", "B elsewhere"])
  })

  it("seeds the demo post once, and not next to existing posts", async () => {
    const server = new FakeServer()
    const store = await LocalStore.open(`seed${++n}`)
    opened.push(store)
    const engine = new SyncEngine(store, server.api(), { seed: { title: "Welcome", blocks: [block("w", "hi")] } })
    await engine.syncNow()
    expect((await store.list()).map((p) => p.title)).toEqual(["Welcome"])
    await engine.syncNow()
    expect((await server.api().listPosts()).length).toBe(1)

    const other = await LocalStore.open(`seed${++n}`)
    opened.push(other)
    await new SyncEngine(other, server.api(), { seed: { title: "Welcome", blocks: [block("w", "hi")] } }).syncNow()
    expect((await other.list()).map((p) => p.title)).toEqual(["Welcome"])
  })

  it("ensurePost fetches a post this device doesn't have", async () => {
    const server = new FakeServer()
    await server.write("p9", { title: "Linked", order: ["a"], ops: [{ opId: "o", blockId: "a", baseRev: 0, block: block("a", "x") }] })
    const { engine } = await device(server)
    expect((await engine.ensurePost("p9"))?.title).toBe("Linked")
    expect(await engine.ensurePost("nope")).toBeUndefined()
  })
})

describe("SyncEngine: fragments", () => {
  it("uploads a captured fragment and downloads others", async () => {
    const server = new FakeServer()
    await server.writeFragment("f_laptop", "from the laptop", t)
    const { store, engine } = await device(server)
    await store.saveFragment("f_phone", "on the bus")
    await engine.syncNow()
    expect((await server.fragments()).map((f) => f.text).sort()).toEqual(["from the laptop", "on the bus"])
    expect((await store.fragments()).map((f) => f.text).sort()).toEqual(["from the laptop", "on the bus"])
    // Nothing left to send.
    server.calls.length = 0
    await engine.syncNow()
    expect(server.calls.filter((c) => c.startsWith("save fragment"))).toEqual([])
  })

  it("captures offline and sends on reconnect", async () => {
    const server = new FakeServer()
    const { store, engine } = await device(server)
    server.offline = true
    await store.saveFragment("f1", "idea")
    await store.saveFragment("f1", "idea, refined")
    await engine.syncNow()
    expect(engine.status.connection).toBe("offline")
    server.offline = false
    await engine.syncNow()
    expect((await server.fragments()).map((f) => f.text)).toEqual(["idea, refined"])
  })

  it("the later edit wins, from either side", async () => {
    const server = new FakeServer()
    const { store, engine } = await device(server)
    await store.saveFragment("f1", "mine")
    await engine.syncNow()
    await server.writeFragment("f1", "edited on the laptop", "2999-01-01T00:00:00.000Z")
    await engine.syncNow()
    expect((await store.getFragment("f1"))?.text).toBe("edited on the laptop")
  })

  it("deletes go both ways", async () => {
    const server = new FakeServer()
    const { store, engine } = await device(server)
    await store.saveFragment("f1", "keep")
    await store.saveFragment("f2", "delete here")
    await store.saveFragment("f3", "delete there")
    await engine.syncNow()
    await store.removeFragment("f2")
    await server.removeFragment("f3")
    await engine.syncNow()
    expect((await server.fragments()).map((f) => f.fragmentId)).toEqual(["f1"])
    expect((await store.fragments()).map((f) => f.fragmentId)).toEqual(["f1"])
    expect((await store.allFragments()).map((f) => f.fragmentId)).toEqual(["f1"])
  })

  it("re-uploads after a test-mode server restart", async () => {
    const server = new FakeServer()
    const { store, engine } = await device(server)
    await store.saveFragment("f1", "survives")
    await engine.syncNow()
    server.restart()
    await engine.syncNow()
    expect((await server.fragments()).map((f) => f.text)).toEqual(["survives"])
  })

  it("starting a post from fragments puts them in order and takes them out of the inbox everywhere", async () => {
    const server = new FakeServer()
    const { store, engine } = await device(server)
    await store.saveFragment("f1", "first line\n\nsecond line")
    await new Promise((r) => setTimeout(r, 5))
    await store.saveFragment("f2", "later thought")
    await store.saveFragment("f3", "not picked")
    const postId = await store.startPostFromFragments(["f2", "f1"])
    expect(texts((await store.get(postId))!.blocks)).toEqual(["first line", "second line", "later thought"])
    await engine.syncNow()
    expect(texts((await server.get(postId))!.blocks)).toEqual(["first line", "second line", "later thought"])
    const used = Object.fromEntries((await server.fragments()).map((f) => [f.fragmentId, f.usedIn]))
    expect(used).toEqual({ f1: postId, f2: postId, f3: null })

    const other = await device(server) // another phone: its own storage, same writer
    await other.engine.syncNow()
    expect((await other.store.fragments()).filter((f) => f.usedIn === null).map((f) => f.fragmentId)).toEqual(["f3"])
  })
})
