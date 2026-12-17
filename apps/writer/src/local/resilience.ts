/**
 * How this phone behaves towards its own server when things go wrong, and what it will and
 * won't take in from it. Pure functions: the sync engine and the screens use them, and the
 * tests drive them directly.
 */
import { MAX_POST_BLOCKS, MAX_TITLE_LENGTH, MAX_VARIANTS } from "@pocketpress/schema"

// ---- Retrying ----

/** Longest wait between automatic retries while the server is down. */
export const MAX_BACKOFF_MS = 5 * 60_000
/** The longest `Retry-After` we obey: a server asking for more than this is treated as asking for this. */
export const MAX_RETRY_AFTER_MS = 30 * 60_000
const BASE_BACKOFF_MS = 2000

/**
 * Wait before retry number `failures` (1 for the first retry): doubles each time up to
 * MAX_BACKOFF_MS, then jittered between half and the whole of that, so phones that failed at the
 * same moment (a deploy) don't come back at the same moment.
 */
export const backoffDelay = (failures: number, random: () => number = Math.random): number => {
  const ceiling = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** Math.max(0, failures - 1))
  return Math.round(ceiling / 2 + random() * (ceiling / 2))
}

/** A random wait of up to `ms`, to spread out phones that were all woken by the same event. */
export const jitter = (ms: number, random: () => number = Math.random): number => Math.round(random() * ms)

/** `Retry-After` is seconds or an HTTP date. Milliseconds to wait, or undefined. */
export const parseRetryAfter = (value: string | null | undefined, now = Date.now()): number | undefined => {
  if (!value) return undefined
  const v = value.trim()
  const ms = /^\d+(\.\d+)?$/.test(v) ? Number(v) * 1000 : Date.parse(v) - now
  return Number.isFinite(ms) ? Math.min(MAX_RETRY_AFTER_MS, Math.max(0, ms)) : undefined
}

export type Failure =
  /** The server will never accept this item as it is (a 4xx other than "slow down"): park it, carry on. */
  | { readonly kind: "refused"; readonly status?: number }
  /** Not the server's answer to this item: it is down, busy, slow or confused. Back off. */
  | { readonly kind: "retry"; readonly afterMs?: number }
  /** The device is out of storage. */
  | { readonly kind: "storageFull" }
  /** The server answered, but with something unreadable (not what the API promises). */
  | { readonly kind: "garbage" }

interface Shaped {
  readonly _tag?: unknown
  readonly name?: unknown
  readonly reason?: { readonly response?: { readonly status?: unknown; readonly headers?: unknown } }
  readonly response?: { readonly status?: unknown; readonly headers?: unknown }
  readonly retryAfterSeconds?: unknown
}

export const isQuotaError = (error: unknown): boolean => {
  const e = error as Shaped | null
  const name = typeof e?.name === "string" ? e.name : ""
  return name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED" || (error instanceof Error && /quota/i.test(error.message) && /exceed|full|reached/i.test(error.message))
}

const header = (headers: unknown, name: string): string | undefined => {
  if (!headers) return undefined
  if (typeof (headers as Headers).get === "function") return (headers as Headers).get(name) ?? undefined
  const found = Object.entries(headers as Record<string, unknown>).find(([k]) => k.toLowerCase() === name)
  return typeof found?.[1] === "string" ? found[1] : undefined
}

/**
 * Sort a failed request into what to do about it. Any 4xx is "refused" for the item it was about,
 * except the ones that mean "later" (408, 425, 429); typed API errors (a 4xx the API declares,
 * like a quota) count the same, so new refusals need no change here.
 */
export const classify = (error: unknown): Failure => {
  if (isQuotaError(error)) return { kind: "storageFull" }
  const e = error as Shaped | null
  if (e === null || typeof e !== "object") return { kind: "retry" }
  const response = e.reason?.response ?? e.response
  const status = typeof response?.status === "number" ? response.status : undefined
  if (status !== undefined) {
    if (status === 429 || status === 408 || status === 425 || status >= 500) {
      const afterMs = parseRetryAfter(header(response?.headers, "retry-after"))
      return afterMs === undefined ? { kind: "retry" } : { kind: "retry", afterMs }
    }
    if (status >= 400) return { kind: "refused", status }
    return { kind: "retry" }
  }
  if (e._tag === "SchemaError" || e.name === "SchemaError") return { kind: "garbage" }
  if (typeof e._tag === "string") {
    // The session ending isn't about the item; a typed "slow down" carries its own wait.
    if (typeof e.retryAfterSeconds === "number") return { kind: "retry", afterMs: Math.min(MAX_RETRY_AFTER_MS, Math.max(0, e.retryAfterSeconds * 1000)) }
    if (e._tag === "Unauthorized" || e._tag === "HttpClientError" || e._tag === "TimeoutError") return { kind: "retry" }
    return { kind: "refused" }
  }
  return { kind: "retry" }
}

// ---- What a post may contain ----

/** Beyond these the server would have refused the post, so a post this size didn't come from it. */
export const MAX_POST_CHARS = 2_000_000
const MAX_RUNS_PER_VARIANT = 5000
const MAX_MARKS_PER_RUN = 12

/**
 * Why a post can't safely be shown or stored here, or null when it's fine: wrong shape, or far
 * past what the server ever accepts (a compromised or buggy server, or a damaged copy on this
 * device). One pass, no allocation, so it's cheap to run on every post that comes in.
 */
export const postProblem = (post: { readonly title?: unknown; readonly blocks?: unknown }): string | null => {
  if (typeof post.title !== "string") return "its title is missing"
  if (post.title.length > MAX_TITLE_LENGTH * 4) return "its title is far too long"
  const blocks = post.blocks
  if (!Array.isArray(blocks)) return "its text is missing"
  if (blocks.length > MAX_POST_BLOCKS) return "it has too many blocks"
  let chars = post.title.length
  const ids = new Set<unknown>()
  for (const b of blocks as ReadonlyArray<Record<string, unknown> | null>) {
    if (b === null || typeof b !== "object" || typeof b.id !== "string") return "a block is damaged"
    if (ids.has(b.id)) return "it has two blocks with the same id"
    ids.add(b.id)
    const variants = b.variants
    if (!Array.isArray(variants) || variants.length < 1 || variants.length > MAX_VARIANTS) return "a block has the wrong number of versions"
    if (typeof b.activeId !== "string") return "a block is damaged"
    for (const v of variants as ReadonlyArray<Record<string, unknown> | null>) {
      if (v === null || typeof v !== "object" || typeof v.id !== "string" || !Array.isArray(v.content)) return "a block is damaged"
      if (v.content.length > MAX_RUNS_PER_VARIANT) return "a block has too many pieces"
      for (const run of v.content as ReadonlyArray<Record<string, unknown> | null>) {
        if (run === null || typeof run !== "object" || typeof run.text !== "string") return "a block is damaged"
        chars += run.text.length
        if (run.marks !== undefined && (!Array.isArray(run.marks) || run.marks.length > MAX_MARKS_PER_RUN)) return "a block is damaged"
      }
      if (chars > MAX_POST_CHARS) return "it is far longer than any post can be"
    }
  }
  return null
}
