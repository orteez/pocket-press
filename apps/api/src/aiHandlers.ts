import {
  AiFailed, AiNotAllowed, AiNothingToRead, AiOff, AiQuotaUsed, AiRefused, AiResting, AiTooLong, CurrentUser, MAX_AI_CHARS, PocketPressApi, SlowDown,
  type ReadBlock, type User
} from "@pocketpress/schema"
import { Config, Effect, Exit, Option } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Accounts } from "./Accounts.ts"
import { Ai, costMicroUsd, promptChars, worstCaseMicroUsd, type AiPrompt, type AiUsage } from "./Ai.ts"
import { checkNotes, readPrompt } from "./aiRead.ts"
import { checkFixes, fixPrompt } from "./aiFix.ts"
import { checkSuggestions, suggestPrompt } from "./aiSuggest.ts"
import { AiStore, type Reserved } from "./AiStore.ts"
import { makeLimiter } from "./rateLimit.ts"
import { isNewAccount } from "./spam.ts"

/** Requests running at once. A call can take minutes, so these are their own gate, apart from MAX_IN_FLIGHT. */
export const AI_PER_ACCOUNT = 2
export const AI_PER_SERVER = 20
/** Attempts an hour per account, successful or not: a failed or refused call gives the quota back but may still cost money. */
export const AI_ATTEMPTS_PER_HOUR = 20

// Placeholders until the owner chooses (docs/deploying.md): deliberately small.
export const DEFAULT_READS_PER_MONTH = 5
export const DEFAULT_NEW_ACCOUNT_READS_PER_MONTH = 2
export const DEFAULT_MONTHLY_BUDGET_USD = 5

/** UTC. Quotas and the budget start again on the first. */
export const monthOf = (now: Date) => now.toISOString().slice(0, 7)

const OFF = "AI help isn't available."

export const AiHandlers = HttpApiBuilder.group(
  PocketPressApi,
  "ai",
  Effect.fn(function* (handlers) {
    const ai = yield* Ai
    const store = yield* AiStore
    const accounts = yield* Accounts
    const perMonth = yield* Config.Int("AI_READS_PER_MONTH").pipe(Config.withDefault(DEFAULT_READS_PER_MONTH))
    const perMonthNew = yield* Config.Int("AI_NEW_ACCOUNT_READS_PER_MONTH").pipe(Config.withDefault(DEFAULT_NEW_ACCOUNT_READS_PER_MONTH))
    const budgetUsd = yield* Config.Number("AI_MONTHLY_BUDGET_USD").pipe(Config.withDefault(DEFAULT_MONTHLY_BUDGET_USD))
    const attempts = makeLimiter(AI_ATTEMPTS_PER_HOUR, 3_600_000)
    const running = new Map<string, number>()
    let total = 0

    const limitFor = (user: User) => (isNewAccount(user.createdAt) ? Math.min(perMonthNew, perMonth) : perMonth)

    /** The signed-in writer, if this server has AI and they haven't switched it off. */
    const writer = Effect.gen(function* () {
      const user = yield* CurrentUser
      if (!ai.enabled || !(yield* accounts.settings(user)).ai) return yield* new AiOff({ message: OFF })
      return user
    })

    /** Holds a place in the gates for as long as the request runs, however it ends. */
    const gated = <A, E, R>(userId: string, effect: Effect.Effect<A, E, R>) =>
      Effect.suspend((): Effect.Effect<A, E | SlowDown, R> => {
        const mine = running.get(userId) ?? 0
        if (mine >= AI_PER_ACCOUNT || total >= AI_PER_SERVER) {
          return Effect.fail(new SlowDown({ retryAfterSeconds: 30, message: mine >= AI_PER_ACCOUNT ? "The AI is still on your last request. Wait for it to finish." : "The AI is busy just now. Try again in a minute." }))
        }
        running.set(userId, mine + 1)
        total++
        return effect.pipe(Effect.ensuring(Effect.sync(() => {
          total--
          const left = (running.get(userId) ?? 1) - 1
          if (left > 0) running.set(userId, left)
          else running.delete(userId)
        })))
      })

    /** One request to the model: permission, size, limits, the call, the check on its answer, and the bill. */
    const ask = Effect.fnUntraced(function* <A>(
      user: User,
      /** The post it is about, and whatever else the writer sends with it. */
      sent: { readonly title: string; readonly blocks: ReadonlyArray<ReadBlock> },
      extraChars: number,
      makePrompt: () => Effect.Effect<AiPrompt, AiNothingToRead>,
      /** None: the answer can't be used. */
      check: (answer: string, prompt: AiPrompt) => Option.Option<A>
    ) {
      if (Option.isNone(yield* store.allowedAt(user.userId))) {
        return yield* new AiNotAllowed({ message: "Allow your text to be sent to the AI first." })
      }
      const chars = sent.blocks.reduce((n, b) => n + b.text.length, sent.title.length + extraChars)
      if (chars > MAX_AI_CHARS) {
        return yield* new AiTooLong({ limit: MAX_AI_CHARS, message: `This post is too long for the AI to read in one go (the most is ${MAX_AI_CHARS.toLocaleString("en-US")} characters).` })
      }
      const prompt = yield* makePrompt()
      if (prompt.blocks.length === 0) return yield* new AiNothingToRead({ message: "Write something first." })
      const wait = attempts.take(user.userId)
      if (wait > 0) return yield* new SlowDown({ retryAfterSeconds: wait, message: "That's a lot of requests for one hour. Try again later." })

      return yield* gated(user.userId, Effect.suspend(() => {
        const limit = limitFor(user)
        const worst = worstCaseMicroUsd(promptChars(prompt))
        const started = Date.now()
        // Filled in as the call goes. Left as it is when the call is cut off part way (the writer
        // closed the sheet, or it ran out of time): then it may have been billed in full.
        const result: { microUsd: number; counted: boolean; outcome: string; usage?: AiUsage } = { microUsd: worst, counted: true, outcome: "cancelled" }
        return Effect.acquireUseRelease(
          Effect.flatMap(
            store.reserve({ userId: user.userId, month: monthOf(new Date()), limit, worstMicroUsd: worst, budgetMicroUsd: Math.floor(budgetUsd * 1_000_000) }),
            (r): Effect.Effect<Extract<Reserved, { ok: true }>, AiResting | AiQuotaUsed> =>
              r.ok ? Effect.succeed(r)
              : r.reason === "budget" ? Effect.fail(new AiResting({ message: "The AI is resting until next month. Your writing is unaffected." }))
              : Effect.fail(new AiQuotaUsed({ limit, message: `You've used your ${limit} AI requests for this month.` }))
          ),
          (reserved) =>
            Effect.gen(function* () {
              const answer = yield* ai.complete(prompt).pipe(
                Effect.catchTag("AiProviderError", (e) => {
                  // Turned away before the model ran: nothing billed. A timeout may have been.
                  if (e.reason !== "timeout") result.microUsd = 0
                  result.counted = false
                  result.outcome = e.status === undefined ? e.reason : `${e.reason} ${e.status}${e.requestId ? ` ${e.requestId}` : ""}`
                  return Effect.fail(new AiFailed({ message: "The AI couldn't be reached. Try again." }))
                })
              )
              result.usage = answer.usage
              result.microUsd = costMicroUsd(answer.usage)
              result.counted = false
              result.outcome = answer.stopReason ?? "unknown"
              // Anything but a finished answer arrives as a success too, so look before reading it.
              if (answer.stopReason === "refusal") return yield* new AiRefused({ message: "The AI wouldn't help with this one." })
              const checked = answer.stopReason === "end_turn" ? check(answer.text, prompt) : Option.none()
              if (Option.isNone(checked)) {
                if (answer.stopReason === "end_turn") result.outcome = "unusable answer"
                return yield* new AiFailed({ message: "The AI's answer didn't come through. Try again." })
              }
              result.counted = true
              result.outcome = "ok"
              return { value: checked.value, remaining: Math.max(0, limit - reserved.used) }
            }),
          (reserved, exit) => {
            if (Exit.isFailure(exit) && result.outcome === "cancelled" && !Exit.hasInterrupts(exit)) {
              // Our own fault, not the writer's: don't charge their quota.
              result.counted = false
              result.outcome = "error"
            }
            // Tokens, cost, time and outcome. Never text, and not who asked.
            console.log(JSON.stringify({ level: "info", msg: "ai call", kind: prompt.kind, model: ai.model, ms: Date.now() - started, outcome: result.outcome, costUsd: result.microUsd / 1_000_000, ...result.usage }))
            return store.settle(reserved.id, { microUsd: result.microUsd, counted: result.counted })
          }
        )
      }))
    })

    return handlers.handleAll({
      account: () =>
        Effect.gen(function* () {
          const user = yield* writer
          const limit = limitFor(user)
          const used = yield* store.used(user.userId, monthOf(new Date()))
          return { allowed: Option.isSome(yield* store.allowedAt(user.userId)), limit, remaining: Math.max(0, limit - used) }
        }),
      allow: () => Effect.flatMap(writer, (user) => store.allow(user.userId, new Date().toISOString())),
      read: ({ payload }) => Effect.gen(function* () {
        const { value, remaining } = yield* ask(yield* writer, payload, 0, () => Effect.succeed(readPrompt(payload.title, payload.blocks)), checkNotes)
        return { notes: value, remaining }
      }),
      suggest: ({ payload }) => Effect.gen(function* () {
        const extra = payload.keep.reduce((n, k) => n + k.length, payload.ask?.length ?? 0)
        const { value, remaining } = yield* ask(yield* writer, payload, extra, () => {
          const target = payload.blocks.find((b) => b.id === payload.blockId)
          if (!target || target.text.trim() === "") return Effect.fail(new AiNothingToRead({ message: "Write something first." }))
          if (target.type !== "paragraph" && target.type !== "list") return Effect.fail(new AiNothingToRead({ message: "Suggestions are for paragraphs and lists." }))
          return Effect.succeed(suggestPrompt(payload, target))
        }, (answer) => checkSuggestions(answer, payload))
        return { suggestions: value, remaining }
      }),
      fix: ({ payload }) => Effect.gen(function* () {
        const sent = { title: "", blocks: [{ id: payload.blockId, type: "paragraph" as const, text: payload.text }] }
        const { value, remaining } = yield* ask(yield* writer, sent, 0, () =>
          payload.text.trim() === ""
            ? Effect.fail(new AiNothingToRead({ message: "Write something first." }))
            : Effect.succeed(fixPrompt(sent.blocks[0]!)),
        (answer) => checkFixes(answer, payload))
        return { fixes: value, remaining }
      })
    })
  })
)
