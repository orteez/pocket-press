import { Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { ApiRoutes } from "../src/handlers.ts"
import { PostStore } from "../src/PostStore.ts"

/** Runs the real routes in-process against a fresh in-memory store, over plain fetch Requests. */
let app: { handler: (r: Request) => Promise<Response>; dispose: () => Promise<void> }
beforeEach(() => {
  app = HttpRouter.toWebHandler(ApiRoutes.pipe(Layer.provide([PostStore.layerMemory, HttpServer.layerServices])), { disableLogger: true })
})
afterEach(() => app.dispose())

const call = (method: string, path: string, body?: unknown) =>
  app.handler(new Request(`http://test${path}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } })
  }))

const t = "2026-01-01T00:00:00.000Z"
const block = (id: string, text: string) => ({
  id, type: "paragraph", rev: 0, activeId: `${id}_v`,
  variants: [{ id: `${id}_v`, content: [{ text }], source: "human", createdAt: t }]
})

describe("HTTP API", () => {
  it("reports test-mode storage", async () => {
    const res = await call("GET", "/api/status")
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ storage: "memory" })
  })

  it("404s an unknown post with a typed error", async () => {
    const res = await call("GET", "/api/posts/nope")
    expect(res.status).toBe(404)
    expect(await res.json()).toMatchObject({ _tag: "PostNotFound", postId: "nope" })
  })

  it("creates a post by syncing, lists it, reads it back and deletes it", async () => {
    const sync = await call("POST", "/api/posts/p1/sync", {
      title: "Hello world",
      order: ["b1"],
      ops: [{ opId: "o1", blockId: "b1", baseRev: 0, block: block("b1", "First words here") }]
    })
    expect(sync.status).toBe(200)
    const body: any = await sync.json()
    expect(body.results[0].status).toBe("Accepted")
    expect(body.post).toMatchObject({ postId: "p1", title: "Hello world", slug: "hello-world", excerpt: "First words here" })

    const list = (await (await call("GET", "/api/posts")).json()) as Array<{ postId: string }>
    expect(list.map((p: { postId: string }) => p.postId)).toEqual(["p1"])

    const got: any = await (await call("GET", "/api/posts/p1")).json()
    expect(got.blocks[0].rev).toBe(1)

    expect((await call("DELETE", "/api/posts/p1")).status).toBe(204)
    expect((await call("GET", "/api/posts/p1")).status).toBe(404)
  })

  it("rejects a malformed sync payload", async () => {
    const res = await call("POST", "/api/posts/p1/sync", { order: "b1", ops: [] })
    expect(res.status).toBe(400)
  })

  it("rejects a block with too many versions", async () => {
    const b = block("b1", "x")
    const variants = Array.from({ length: 6 }, (_, i) => ({ ...b.variants[0]!, id: `v${i}` }))
    const res = await call("POST", "/api/posts/p1/sync", {
      order: ["b1"], ops: [{ opId: "o1", blockId: "b1", baseRev: 0, block: { ...b, variants, activeId: "v0" } }]
    })
    expect(res.status).toBe(400)
  })
})
