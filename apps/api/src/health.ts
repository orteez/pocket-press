import { Effect, Option } from "effect"
import { HttpRouter, HttpServerResponse } from "effect/http"
import { Db } from "./Db.ts"
import { loopDelay } from "./overload.ts"

type Check = { at: number; ok: boolean; ms: number }
let cached: Check | undefined
let inFlight: Promise<Check> | undefined

/**
 * GET /healthz: cheap and always answered, whatever the load. Checks the database with a short
 * timeout, and caches the answer for a few seconds so hammering it costs the database nothing.
 */
export const HealthRoutes = HttpRouter.add(
  "GET",
  "/healthz",
  Effect.gen(function* () {
    const db = yield* Effect.serviceOption(Db)
    if (!cached || Date.now() - cached.at > 3000) {
      const start = Date.now()
      const probe = Option.match(db, {
        onNone: () => Effect.succeed(true),
        onSome: (d) => d.query("select 1").pipe(Effect.as(true), Effect.timeoutOrElse({ duration: "2 seconds", orElse: () => Effect.succeed(false) }), Effect.catchCause(() => Effect.succeed(false)))
      })
      inFlight ??= Effect.runPromise(probe).then((ok) => ({ at: Date.now(), ok, ms: Date.now() - start })).finally(() => { inFlight = undefined })
      const pending = inFlight
      cached = yield* Effect.promise(() => pending)
    }
    const c = cached
    return HttpServerResponse.jsonUnsafe(
      { ok: c.ok, database: Option.isSome(db) ? (c.ok ? "ok" : "unreachable") : "none", dbMs: c.ms, loopMaxMs: loopDelay.lastMaxMs },
      { status: c.ok ? 200 : 503, headers: { "cache-control": "no-store" } }
    )
  })
)
