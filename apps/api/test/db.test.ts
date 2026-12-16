import { Effect } from "effect"
import { EventEmitter } from "node:events"
import { describe, expect, it } from "vitest"
import { makeDb } from "../src/Db.ts"

/** A pool that hands out clients which fail the way a briefly-down database does. */
const fakePool = (failOn: string) => {
  const released: Array<unknown> = []
  const client = Object.assign(new EventEmitter(), {
    query: async (sql: string) => {
      if (sql === failOn) throw new Error(`down: ${sql}`)
      return { rows: [] }
    },
    release: (err?: unknown) => void released.push(err ?? "ok")
  })
  return { pool: { connect: async () => client, query: client.query } as never, released, client }
}

describe("transactions when the database is flaky", () => {
  it("gives the connection back when BEGIN fails", async () => {
    const { pool, released } = fakePool("begin")
    await expect(Effect.runPromise(makeDb(pool).tx(() => Effect.succeed(1)))).rejects.toThrow()
    expect(released).toHaveLength(1)
  })
  it("closes (rather than reuses) a connection that can't roll back", async () => {
    const { pool, released } = fakePool("rollback")
    await expect(Effect.runPromise(makeDb(pool).tx(() => Effect.die(new Error("boom"))))).rejects.toThrow("boom")
    expect(released).toEqual([true])
  })
  it("survives the connection dropping mid-transaction (an 'error' event on a checked-out client)", async () => {
    const { pool, client } = fakePool("none")
    const out = await Effect.runPromise(makeDb(pool).tx(() => Effect.sync(() => client.emit("error", new Error("Connection terminated unexpectedly")))))
    expect(out).toBe(true)
    expect(client.listenerCount("error")).toBe(0)
  })
  it("releases normally after a clean commit", async () => {
    const { pool, released } = fakePool("none")
    expect(await Effect.runPromise(makeDb(pool).tx(() => Effect.succeed(1)))).toBe(1)
    expect(released).toEqual(["ok"])
  })
})
