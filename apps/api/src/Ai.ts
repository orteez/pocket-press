import Anthropic from "@anthropic-ai/sdk"
import type { ReadBlock } from "@pocketpress/schema"
import { Config, Context, Data, Effect, Layer, Option, Redacted } from "effect"
import { Mailer } from "./Mailer.ts"
import { PostStore } from "./PostStore.ts"

/**
 * The only thing that talks to a model (docs/adr/0002). One service with a real implementation
 * (Claude, through the official SDK), a fake for tests and local development, and "off".
 * It knows nothing about quotas or posts: callers give it a prompt and check what comes back.
 */

export const AI_MODEL = "claude-opus-5-6"
export const AI_MAX_TOKENS = 16_000
/** One attempt at the provider; a timeout or overload is tried once more. */
export const AI_ATTEMPT_TIMEOUT_MS = 75_000

/** List prices in micro-dollars per token (USD per million), checked 2026-12-22. */
const PRICE = { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 }

export interface AiUsage {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
}

export const costMicroUsd = (u: AiUsage): number =>
  Math.ceil(u.inputTokens * PRICE.input + u.outputTokens * PRICE.output + u.cacheReadTokens * PRICE.cacheRead + u.cacheWriteTokens * PRICE.cacheWrite)

/** The most a request could cost. A token is at least a character, so characters bound the input. */
export const worstCaseMicroUsd = (chars: number): number => Math.ceil(chars * PRICE.cacheWrite + AI_MAX_TOKENS * PRICE.output)

export interface AiPrompt {
  /** What the prompt is for: the log line says it, and the fake answers by it. */
  readonly kind: "read" | "suggest" | "fix"
  readonly effort: "low" | "medium"
  readonly system: string
  /**
   * The part of the message that the next request about this post repeats byte for byte. It is cached
   * at the provider for five minutes, so it costs a little more once and very little after that.
   */
  readonly shared?: string
  readonly user: string
  /** The JSON Schema the answer must follow. */
  readonly schema: Record<string, unknown>
  /** The same blocks as in the text above, for the fake to quote from. The real model only sees the text. */
  readonly blocks: ReadonlyArray<ReadBlock & { readonly ref: string }>
  /** The block to reword or fix. */
  readonly target?: ReadBlock
}

/** Every character of a prompt that is billed. */
export const promptChars = (p: AiPrompt): number =>
  p.system.length + (p.shared?.length ?? 0) + p.user.length + JSON.stringify(p.schema).length

export interface AiAnswer {
  readonly stopReason: string | null
  readonly text: string
  readonly usage: AiUsage
}

export class AiProviderError extends Data.TaggedError("AiProviderError")<{
  readonly reason: "timeout" | "unavailable" | "rejected"
  readonly status?: number | undefined
  readonly requestId?: string | undefined
}> {}

export interface AiShape {
  readonly enabled: boolean
  readonly model: string
  /** Interrupting it cancels the request at the provider. */
  readonly complete: (prompt: AiPrompt) => Effect.Effect<AiAnswer, AiProviderError>
}

const providerError = (err: unknown): AiProviderError => {
  // Only the status and the request id are kept: an error message could quote the writer's text.
  if (err instanceof Anthropic.APIConnectionTimeoutError) return new AiProviderError({ reason: "timeout" })
  if (err instanceof Anthropic.APIError) {
    const status = err.status
    return new AiProviderError({ reason: status === undefined || status === 429 || status >= 500 ? "unavailable" : "rejected", status, requestId: err.requestID ?? undefined })
  }
  return new AiProviderError({ reason: "unavailable" })
}

/** The real one. `baseURL` and `fetch` are for tests of this adapter. */
export const anthropicAi = (apiKey: string, options: { fetch?: typeof fetch } = {}): AiShape => {
  // Logging stays off whatever ANTHROPIC_LOG says: the SDK's debug log includes request bodies.
  const client = new Anthropic({ apiKey, authToken: null, maxRetries: 1, timeout: AI_ATTEMPT_TIMEOUT_MS, logLevel: "off", ...options })
  return {
    enabled: true,
    model: AI_MODEL,
    complete: (prompt) =>
      Effect.tryPromise({
        try: (signal) =>
          client.messages.create({
            model: AI_MODEL,
            max_tokens: AI_MAX_TOKENS,
            system: prompt.system,
            messages: [{
              role: "user",
              content: prompt.shared === undefined ? prompt.user : [
                // The breakpoint covers everything before it too: the instructions and the post.
                { type: "text", text: prompt.shared, cache_control: { type: "ephemeral" } },
                { type: "text", text: prompt.user }
              ]
            }],
            output_config: { effort: prompt.effort, format: { type: "json_schema", schema: prompt.schema } }
          }, { signal }),
        catch: providerError
      }).pipe(
        Effect.map((r): AiAnswer => ({
          stopReason: r.stop_reason,
          // The answer is the last text block (thinking blocks come first).
          text: r.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).at(-1) ?? "",
          usage: {
            inputTokens: r.usage.input_tokens,
            outputTokens: r.usage.output_tokens,
            cacheReadTokens: r.usage.cache_read_input_tokens ?? 0,
            cacheWriteTokens: r.usage.cache_creation_input_tokens ?? 0
          }
        }))
      )
  }
}

/** Three made-up suggestions. The last one invents a price, which the checks must drop. */
const fakeSuggestions = (text: string) => {
  const shorter = text.split("\n").map((line) => {
    const words = line.split(" ")
    return words.slice(0, Math.max(1, Math.ceil(words.length * 0.6))).join(" ")
  }).join("\n")
  return [
    { what: "Shorter", text: shorter },
    { what: "Ends on a beat", text: `${text} And that was that.` },
    { what: "Adds a price", text: `${text} It cost 4711 euros.` }
  ]
}

/** The slips the fake knows, and one change to a number, which the checks must drop. */
const FAKE_SLIPS: ReadonlyArray<readonly [RegExp, string, string]> = [
  [/\bteh \S+/, "the", "Spelling"],
  [/\bdont \S+/, "don't", "Missing apostrophe"],
  [/\brecieve\S*/, "receive", "Spelling"],
  [/\ba apple\S*/, "an", "Article"]
]
const fakeFixes = (text: string) => [
  ...FAKE_SLIPS.flatMap(([pattern, right, why]) => {
    const find = pattern.exec(text)?.[0]
    return find ? [{ find, replace: find.replace(/^(teh|dont|recieve|a)/, right), why }] : []
  }),
  ...[...text.matchAll(/\d+/g)].slice(0, 1).map((m) => ({ find: m[0], replace: `${m[0]}0`, why: "Number" }))
]

/**
 * No network and no cost: notes, fixes and suggestions made from the post's own words. Words in the post steer it, so
 * every failure can be seen on a phone: [fake:slow], [fake:down], [fake:refusal], [fake:nothing].
 */
export const fakeAi: AiShape = {
  enabled: true,
  model: AI_MODEL,
  complete: (prompt) => {
    const all = prompt.blocks.map((b) => b.text).join("\n")
    const answer = (stopReason: string, items: ReadonlyArray<unknown>): AiAnswer => ({
      stopReason,
      text: JSON.stringify({ [{ read: "notes", suggest: "suggestions", fix: "fixes" }[prompt.kind]]: items }),
      usage: { inputTokens: Math.ceil((prompt.user.length + (prompt.shared?.length ?? 0)) / 4), outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 }
    })
    const words = (text: string) => text.split(/\s+/).slice(0, 5).join(" ")
    const written = prompt.blocks.filter((b) => b.text.trim() !== "")
    const first = written[0]
    const last = written.at(-1)
    const notes = [
      ...(first ? [{ kind: "question", block: first.ref, quote: words(first.text), note: "What made you start here?" }] : []),
      ...(last && last !== first ? [{ kind: "strongest", block: last.ref, quote: words(last.text), note: "This lands well." }] : [])
    ]
    if (all.includes("[fake:down]")) return Effect.fail(new AiProviderError({ reason: "unavailable", status: 529 }))
    if (all.includes("[fake:refusal]")) return Effect.succeed(answer("refusal", []))
    if (all.includes("[fake:nothing]")) return Effect.succeed(answer("end_turn", []))
    const target = prompt.target?.text ?? ""
    const done = Effect.succeed(answer("end_turn", prompt.kind === "read" ? notes : prompt.kind === "fix" ? fakeFixes(target) : fakeSuggestions(target)))
    return all.includes("[fake:slow]") ? Effect.andThen(Effect.sleep("20 seconds"), done) : done
  }
}

export const aiOff: AiShape = { enabled: false, model: AI_MODEL, complete: () => Effect.die(new Error("AI is off")) }

/**
 * ANTHROPIC_API_KEY switches AI on. AI_FAKE=1 uses the fake instead, only in test mode (in-memory
 * store, no email service), so a stray variable can't put made-up notes on a real server.
 */
export class Ai extends Context.Service<Ai, AiShape>()("pocketpress/Ai") {
  static readonly layerFromEnv = Layer.effect(
    Ai,
    Effect.gen(function* () {
      const wantFake = yield* Config.Boolean("AI_FAKE").pipe(Config.withDefault(false))
      const mailer = yield* Mailer
      const store = yield* PostStore
      if (wantFake) {
        if (mailer.kind === "log" && store.kind === "memory") {
          yield* Effect.logWarning("AI_FAKE on: AI help answers with made-up notes and suggestions. Local testing only.")
          return fakeAi
        }
        yield* Effect.logWarning("AI_FAKE is set but an email service or a database is configured: it is ignored.")
      }
      const key = yield* Config.option(Config.Redacted("ANTHROPIC_API_KEY"))
      const value = Option.match(key, { onNone: () => "", onSome: (k) => Redacted.value(k).trim() })
      return value === "" ? aiOff : anthropicAi(value)
    })
  )
}
