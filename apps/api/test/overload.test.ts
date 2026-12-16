import { ConfigProvider, Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { afterEach, describe, expect, it } from "vitest"
import { makeDb } from "../src/Db.ts"
import { ApiRoutes } from "../src/handlers.ts"
import { BlogAddress, trimSlashes } from "../src/blog.ts"
import { HealthRoutes } from "../src/health.ts"
import { Mailer } from "../src/Mailer.ts"
import { makeGate, makeKeyedGate, Overloaded } from "../src/overload.ts"
import { MAX_SMALL_BODY_BYTES } from "../src/security.ts"
import { stores } from "./layers.ts"

const tick = () => new Promise((r) => setTimeout(r, 5))

describe("gates", () => {
  it("runs a few at once, queues a few, and refuses the rest at once", async () => {
    const gate = makeGate(1, 1, "things")
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    const first = Effect.runPromise(gate.run(Effect.promise(() => held).pipe(Effect.as("first"))))
    const second = Effect.runPromise(gate.run(Effect.succeed("second")))
    await tick()
    await expect(Effect.runPromise(gate.run(Effect.succeed("third")))).rejects.toBeInstanceOf(Overloaded)
    release()
    expect(await first).toBe("first")
    expect(await second).toBe("second")
    expect(await Effect.runPromise(gate.run(Effect.succeed("again")))).toBe("again")
  })
  it("gives the permit back when a running or waiting effect fails", async () => {
    const gate = makeGate(1, 4, "things")
    await expect(Effect.runPromise(gate.run(Effect.die(new Error("boom"))))).rejects.toThrow("boom")
    expect(gate.busy).toBe(0)
  })
  it("limits one key without affecting another", async () => {
    const keyed = makeKeyedGate(1, 0, "syncs")
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    const a = Effect.runPromise(keyed("a", Effect.promise(() => held)))
    await tick()
    await expect(Effect.runPromise(keyed("a", Effect.void))).rejects.toMatchObject({ status: 429 })
    await Effect.runPromise(keyed("b", Effect.void))
    release()
    await a
  })
})

describe("database busy", () => {
  const poolFailing = (err: Error & { code?: string }, extra: object = {}) =>
    ({ connect: async () => { throw err }, query: async () => { throw err }, ...extra }) as never
  it("a full pool (connect timeout) is Overloaded, not a hang or an opaque error", async () => {
    const db = makeDb(poolFailing(new Error("timeout exceeded when trying to connect")))
    await expect(Effect.runPromise(db.tx(() => Effect.void))).rejects.toBeInstanceOf(Overloaded)
    const other = makeDb(poolFailing(new Error("syntax error")))
    await expect(Effect.runPromise(other.query("select 1"))).rejects.not.toBeInstanceOf(Overloaded) // other errors stay errors
  })
  it("a statement or lock timeout is Overloaded", async () => {
    const db = makeDb(poolFailing(Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" })))
    await expect(Effect.runPromise(db.query("select pg_sleep(60)"))).rejects.toBeInstanceOf(Overloaded)
  })
  it("refuses new work at once when too many callers are already waiting for a connection", async () => {
    const db = makeDb({ waitingCount: 500, connect: async () => { throw new Error("never reached") }, query: async () => ({ rows: [] }) } as never)
    await expect(Effect.runPromise(db.query("select 1"))).rejects.toBeInstanceOf(Overloaded)
    await expect(Effect.runPromise(db.tx(() => Effect.void))).rejects.toBeInstanceOf(Overloaded)
  })
})

describe("regexes that could be slow", () => {
  it("trailing-slash trimming is linear (the regex version took 0.4 s on 16 KB, 40 s on 200 KB)", () => {
    const start = performance.now()
    expect(trimSlashes("/".repeat(500_000) + "a" + "/".repeat(500_000))).toBe("/".repeat(500_000) + "a")
    expect(trimSlashes("///")).toBe("")
    expect(performance.now() - start).toBeLessThan(100)
  })
})

const apps: Array<{ dispose: () => Promise<void> }> = []
afterEach(async () => { await Promise.all(apps.splice(0).map((a) => a.dispose())) })
const makeApp = () => {
  const config = ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))
  const app = HttpRouter.toWebHandler(
    Layer.mergeAll(ApiRoutes, HealthRoutes).pipe(Layer.provide([stores.pipe(Layer.provide(config)), BlogAddress.layer, Mailer.layerLog, HttpServer.layerServices, config])),
    { disableLogger: true }
  ) as { handler: (r: Request) => Promise<Response>; dispose: () => Promise<void> }
  apps.push(app)
  const call = (method: string, path: string, body?: unknown, cookie?: string) =>
    app.handler(new Request(`http://pp.test${path}`, {
      method, headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    }))
  return call
}

describe("over HTTP", () => {
  it("/healthz answers ok", async () => {
    const res = await makeApp()("GET", "/healthz")
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true })
  })
  it("a big body to an ordinary endpoint is refused, not parsed", async () => {
    const res = await makeApp()("POST", "/api/auth/link", { email: "a@b.co", pad: "x".repeat(MAX_SMALL_BODY_BYTES + 1) })
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect(res.status).toBeLessThan(500)
  })
  it("a flood of syncs from one account never gets a 5xx (anything turned away is a 429 with Retry-After), and honest syncs still work after", async () => {
    const call = makeApp()
    const link = await (await call("POST", "/api/auth/link", { email: "flood@x.io" })).json() as { devLink: string }
    const verify = await call("POST", "/api/auth/verify", { token: new URL(link.devLink).searchParams.get("signin")! })
    const cookie = verify.headers.get("set-cookie")!.split(";")[0]!
    const t = "2026-01-01T00:00:00.000Z"
    const body = { title: "t", order: ["b1"], ops: [{ opId: "o", blockId: "b1", baseRev: 0, block: { id: "b1", type: "paragraph", rev: 0, activeId: "v", variants: [{ id: "v", content: [{ text: "hi" }], source: "human", createdAt: t }] } }] }
    const responses = await Promise.all([...Array(60)].map((_, i) => call("POST", `/api/posts/p${i}/sync`, body, cookie)))
    const codes = responses.map((r) => r.status)
    expect(codes.filter((c) => c >= 500)).toEqual([])
    expect(codes).toContain(200)
    // Whatever was turned away says when to come back.
    for (const r of responses.filter((r) => r.status === 429)) expect(r.headers.get("retry-after")).toBeTruthy()
    expect((await call("POST", "/api/posts/after/sync", body, cookie)).status).toBe(200)
  })
})
