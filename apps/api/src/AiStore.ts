import { Context, Effect, Layer, Option } from "effect"

/**
 * What the server remembers about AI use: who has agreed to it, and one line per request with what
 * it cost. Never any text. The lines are both the per-account quota (the `counted` ones) and the
 * server's monthly spend (all of them).
 */

export interface Reservation {
  readonly userId: string
  /** "2026-12" (UTC). */
  readonly month: string
  /** Requests this account may make in a month. */
  readonly limit: number
  /** The most this request could cost, held against the budget until it's settled. Micro-dollars. */
  readonly worstMicroUsd: number
  readonly budgetMicroUsd: number
}

export type Reserved =
  | { readonly ok: true; readonly id: string; readonly used: number }
  | { readonly ok: false; readonly reason: "quota" | "budget" }

export interface AiStoreShape {
  readonly allowedAt: (userId: string) => Effect.Effect<Option.Option<string>>
  readonly allow: (userId: string, at: string) => Effect.Effect<void>
  readonly revoke: (userId: string) => Effect.Effect<void>
  readonly used: (userId: string, month: string) => Effect.Effect<number>
  readonly spent: (month: string) => Effect.Effect<number>
  /** Check the quota and the budget and hold a place in both, in one step, so parallel requests can't slip past. */
  readonly reserve: (r: Reservation) => Effect.Effect<Reserved>
  /** What it really cost, and whether it counts against the writer's quota. */
  readonly settle: (id: string, result: { readonly microUsd: number; readonly counted: boolean }) => Effect.Effect<void>
  /** The account is going: drop what's personal. What it cost stays in the server's total. */
  readonly forget: (userId: string) => Effect.Effect<void>
}

export class AiStore extends Context.Service<AiStore, AiStoreShape>()("pocketpress/AiStore") {
  static readonly layerMemory = Layer.sync(AiStore, () => {
    const allowed = new Map<string, string>()
    const calls = new Map<string, { userId: string | null; month: string; microUsd: number; counted: boolean }>()
    let next = 0
    const usedBy = (userId: string, month: string) => {
      let n = 0
      for (const c of calls.values()) if (c.userId === userId && c.month === month && c.counted) n++
      return n
    }
    const spentIn = (month: string) => {
      let n = 0
      for (const c of calls.values()) if (c.month === month) n += c.microUsd
      return n
    }
    return AiStore.of({
      allowedAt: (userId) => Effect.sync(() => Option.fromUndefinedOr(allowed.get(userId))),
      allow: (userId, at) => Effect.sync(() => void (allowed.has(userId) || allowed.set(userId, at))),
      revoke: (userId) => Effect.sync(() => void allowed.delete(userId)),
      used: (userId, month) => Effect.sync(() => usedBy(userId, month)),
      spent: (month) => Effect.sync(() => spentIn(month)),
      reserve: (r) => Effect.sync((): Reserved => {
        const used = usedBy(r.userId, r.month)
        if (used >= r.limit) return { ok: false, reason: "quota" }
        if (spentIn(r.month) + r.worstMicroUsd > r.budgetMicroUsd) return { ok: false, reason: "budget" }
        const id = `ai_${++next}`
        calls.set(id, { userId: r.userId, month: r.month, microUsd: r.worstMicroUsd, counted: true })
        return { ok: true, id, used: used + 1 }
      }),
      settle: (id, result) => Effect.sync(() => {
        const call = calls.get(id)
        if (call) Object.assign(call, result)
      }),
      forget: (userId) => Effect.sync(() => {
        allowed.delete(userId)
        for (const c of calls.values()) if (c.userId === userId) c.userId = null
      })
    })
  })
}
