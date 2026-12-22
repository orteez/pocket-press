import { Config, Effect, Option, Schema } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { createHash, timingSafeEqual } from "node:crypto"
import { blockedFor, makeClientIp, record, SlidingWindow } from "./limits.ts"
import { MailStore } from "./MailStore.ts"
import { Mailer } from "./Mailer.ts"

/**
 * Where Postmark reports bounces and spam complaints (https://postmarkapp.com/developer/webhooks).
 * It signs nothing, and authenticates with the name and password in the webhook's address:
 * `https://postmark:<POSTMARK_WEBHOOK_SECRET>@<host>/api/webhooks/postmark`.
 * It retries on 5xx, 408 and 429, and drops the report on any other 4xx.
 */
export const POSTMARK_WEBHOOK_PATH = "/api/webhooks/postmark"
/** Long enough that it can't be guessed, which is what keeps strangers out: the limits only bound the work they cause. */
export const MIN_WEBHOOK_SECRET = 32
/**
 * Per minute. Refused calls are counted apart from Postmark's own, so a flood of them (even from the
 * same address, behind a misconfigured proxy) can't turn real reports away.
 */
export const WEBHOOK_LIMITS = { windowMs: 60_000, refusedPerClient: 20, reports: 600 }

const Address = Schema.String.check(Schema.isMinLength(3), Schema.isMaxLength(320), Schema.isPattern(/^[^\s@]+@[^\s@]+$/))
const Stream = Schema.optional(Schema.String)
const Report = Schema.Union([
  Schema.Struct({ RecordType: Schema.Literal("Bounce"), Email: Address, Type: Schema.String, Inactive: Schema.optional(Schema.Boolean), MessageStream: Stream }),
  Schema.Struct({ RecordType: Schema.Literal("SpamComplaint"), Email: Address, MessageStream: Stream })
])
const decodeReport = Schema.decodeUnknownOption(Report)

/** Bounces that mean "never": the address doesn't exist, or Postmark has given up on it. A full mailbox or a slow server doesn't count. */
const isHard = (type: string, inactive: boolean | undefined) =>
  type === "HardBounce" || type === "BadEmailAddress" || (inactive === true && type !== "ManuallyDeactivated")

const digest = (text: string) => createHash("sha256").update(text).digest()
/** The password of a Basic Authorization header; empty when there isn't one. */
const passwordIn = (header: string | undefined) => {
  const basic = /^Basic ([A-Za-z0-9+/=]+)$/i.exec(header ?? "")
  const pair = basic ? Buffer.from(basic[1]!, "base64").toString("utf8") : ""
  return pair.includes(":") ? pair.slice(pair.indexOf(":") + 1) : ""
}

const answer = (status: number, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: { "cache-control": "no-store", ...headers } })

/** Off (404, like any unknown address) unless email and POSTMARK_WEBHOOK_SECRET are both configured. */
export const PostmarkWebhookRoutes = HttpRouter.use(Effect.fnUntraced(function* (router) {
  const secret = Option.getOrElse(yield* Config.option(Config.String("POSTMARK_WEBHOOK_SECRET")), () => "").trim()
  const { kind } = yield* Mailer
  if (kind !== "email") {
    if (secret) yield* Effect.logWarning("POSTMARK_WEBHOOK_SECRET is set but email isn't configured: the webhook stays off.")
    return
  }
  if (!secret) {
    return yield* Effect.logWarning("POSTMARK_WEBHOOK_SECRET isn't set: bounces and spam complaints aren't recorded, so mail to those addresses is still tried.")
  }
  if (secret.length < MIN_WEBHOOK_SECRET) {
    return yield* Effect.die(new Error(`POSTMARK_WEBHOOK_SECRET must be at least ${MIN_WEBHOOK_SECRET} characters, e.g. from "openssl rand -hex 32".`))
  }
  const expected = digest(secret)
  const store = yield* MailStore
  const clientIp = yield* makeClientIp
  const calls = new SlidingWindow(WEBHOOK_LIMITS.windowMs)

  yield* router.add("POST", POSTMARK_WEBHOOK_PATH, Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    // Hashed first, so the comparison is between equal lengths and takes the same time however wrong the guess.
    const known = timingSafeEqual(digest(passwordIn(request.headers["authorization"])), expected)
    const now = Date.now()
    const rules = [known ? { limiter: calls, key: "reports", max: WEBHOOK_LIMITS.reports } : { limiter: calls, key: `c|${yield* clientIp}`, max: WEBHOOK_LIMITS.refusedPerClient }]
    const wait = blockedFor(rules, now)
    if (wait !== undefined) return answer(429, { error: "slow_down" }, { "retry-after": String(Math.max(1, wait)) })
    record(rules, now)
    if (!known) return answer(401, { error: "unauthorized" }, { "www-authenticate": "Basic realm=\"postmark\"" })

    // Too big to read, or not JSON.
    const body = yield* request.json.pipe(Effect.option)
    if (Option.isNone(body)) return answer(400, { error: "bad_request" })
    const report = decodeReport(body.value)
    if (Option.isNone(report)) {
      // Other events (a delivery, say) are fine to receive and not ours to act on; a broken bounce isn't.
      const type = (body.value as { RecordType?: unknown } | null)?.RecordType
      if (typeof type === "string" && type !== "Bounce" && type !== "SpamComplaint") return answer(200, { ok: true })
      return answer(422, { error: "not_a_report" })
    }
    const r = report.value
    // Account mail only: what a newsletter's reader does (ADR 0006) mustn't stop them signing in.
    if (r.MessageStream !== undefined && r.MessageStream !== "outbound") return answer(200, { ok: true })
    if (r.RecordType === "SpamComplaint") yield* store.block(r.Email, "complaint")
    else if (isHard(r.Type, r.Inactive)) yield* store.block(r.Email, "bounce")
    return answer(200, { ok: true })
  }))
}))
