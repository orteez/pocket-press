import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { makeDb } from "../src/Db.ts"

/** A pool that hands out clients which fail the way a briefly-down database does. */
const fakePool = (failOn: string) => {
  const released: Array<unknown> = []
  const client = {
    query: async (sql: string) => {
      if (sql === failOn) throw new Error(`down: ${sql}`)
      return { rows: [] }
    },
    release: (err?: unknown) => void released.push(err ?? "ok")
  }
  return { pool: { connect: async () => client, query: client.query } as never, released }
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
  it("releases normally after a clean commit", async () => {
    const { pool, released } = fakePool("none")
    expect(await Effect.runPromise(makeDb(pool).tx(() => Effect.succeed(1)))).toBe(1)
    expect(released).toEqual(["ok"])
  })
})
