import { ByteSize, Config, Effect, Option } from "effect"
import { HttpIncomingMessage, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { MAX_IMAGE_BYTES } from "@pocketpress/schema"
import { originOf } from "./auth.ts"
import { MEMORY_UPLOAD_PATH } from "./ImageFiles.ts"
import { makeGate, makeKeyedGate, Overloaded } from "./overload.ts"
import { POSTMARK_WEBHOOK_PATH } from "./postmarkWebhook.ts"

/**
 * Cross-site writes. The session cookie is SameSite=Lax, which still rides along on requests from
 * other pages on the same site (a blog on a sibling subdomain, say). A browser says where a write
 * came from in `Origin`, so a state-changing /api request whose Origin isn't this server is refused.
 * Requests with no Origin (tests, curl, server-to-server) carry no ambient browser cookie risk.
 * Sign in with Apple posts the browser back from appleid.apple.com, and has its own state check.
 */
/** No request body is read past this. Unset, Effect reads whatever it is sent: an unsigned request could make the server buffer gigabytes. */
export const MAX_BODY_BYTES = 8 * 1024 * 1024
/** Sign-in, report, OAuth and webhook requests are small; strangers get a far smaller limit than signed-in writers syncing posts. */
export const MAX_PUBLIC_BODY_BYTES = 32 * 1024
const SUBSCRIPTION_PATH = /^(\/@[^/]+)?\/subscribe(\/confirm)?$|^\/unsubscribe$/
const isPublicForm = (path: string) =>
  path.startsWith("/api/auth/") || path.startsWith("/oauth/") || path === "/report" || path === POSTMARK_WEBHOOK_PATH || SUBSCRIPTION_PATH.test(path)
/**
 * Everything else takes small JSON (a title, an email, a settings form), so it gets a small cap: a
 * multi-megabyte body to /api/auth/link is only ever an attack, and parsing one costs CPU and memory.
 * Only block syncs and assistant (MCP) calls carry real documents.
 */
export const MAX_SMALL_BODY_BYTES = 256 * 1024
const LARGE_BODY_PATH = /^\/api\/posts\/[^/]+\/sync$|^\/mcp(\/|$)/
const SYNC_OR_EXPORT = /^\/api\/posts\/[^/]+\/sync$|^\/api\/account\/export$|^\/mcp(\/|$)/

/** At most this many requests in flight at once (a request holds memory and maybe a database connection); more are turned away with a 503 and Retry-After. */
const MAX_IN_FLIGHT = Number(process.env.MAX_IN_FLIGHT) || 400
/** A request that hasn't finished by now is abandoned. */
const REQUEST_TIMEOUT = "45 seconds"
/** A model reads and thinks for longer than that: two attempts at the provider fit in this (see Ai.ts). The writer app waits a little longer still. */
const AI_REQUEST_TIMEOUT = "170 seconds"
const AI_PATH = /^\/api\/ai\/(read|suggest|fix)$/
/** A request body must arrive within this long (an 8 MiB sync at 1 Mbit/s takes about a minute). */
const BODY_TIMEOUT = "90 seconds"
// Syncs, exports and assistant calls parse and re-encode whole documents, which blocks the event loop for
// tens of milliseconds each. Let a few run at once and queue a few more; one client gets less than the whole queue.
const heavy = makeGate(3, 24, "large requests")
const heavyPerClient = makeKeyedGate(2, 4, "large requests from one client")
let inFlight = 0
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"])
const OAUTH_CALLBACK = /^\/api\/auth\/[a-z]+\/callback$/

export const isSameOrigin = (origin: string, ownHosts: ReadonlyArray<string | undefined>): boolean => {
  const o = URL.parse(origin)
  if (!o || (o.protocol !== "https:" && o.protocol !== "http:")) return false
  return ownHosts.some((h) => h !== undefined && h.split(",")[0]!.trim().toLowerCase() === o.host.toLowerCase())
}

/** Headers every response should carry; a route that sets its own (blog pages) keeps its own. */
const defaults = (https: boolean): Record<string, string> => ({
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "content-security-policy": "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
  ...(https ? { "strict-transport-security": "max-age=15552000" } : {})
})

const busyResponse = (o: Overloaded) =>
  HttpServerResponse.jsonUnsafe(
    { message: o.status === 429 ? "You're doing that too fast. Please wait a moment and try again." : "PocketPress is busy right now. Please try again in a moment." },
    { status: o.status, headers: { "retry-after": String(o.retryAfterSeconds), "cache-control": "no-store" } }
  )

export const SecurityMiddleware = HttpRouter.middleware(
  Effect.gen(function* () {
    const publicUrl = yield* Config.option(Config.String("PUBLIC_URL"))
    return (httpEffect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const path = URL.parse(request.url, "http://x")?.pathname ?? ""
        const origin = request.headers["origin"]
        if (origin !== undefined && !SAFE_METHODS.has(request.method) && (path.startsWith("/api/") || path.startsWith("/oauth/") || path === "/report") && !OAUTH_CALLBACK.test(path)) {
          const own = [request.headers["host"], URL.parse(request.originalUrl)?.host, request.headers["x-forwarded-host"], Option.getOrUndefined(Option.map(publicUrl, (u) => URL.parse(u)?.host))]
          if (!isSameOrigin(origin, own)) {
            return HttpServerResponse.jsonUnsafe({ message: "Cross-site request refused." }, { status: 403 })
          }
        }
        // Health checks are exempt from everything below, so they answer even when the server is saturated.
        if (path === "/healthz") return yield* httpEffect
        const large = LARGE_BODY_PATH.test(path)
        const limit = large ? MAX_BODY_BYTES : isPublicForm(path) ? MAX_PUBLIC_BODY_BYTES : path.startsWith(MEMORY_UPLOAD_PATH) ? MAX_IMAGE_BYTES : MAX_SMALL_BODY_BYTES
        const maxBody = Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(limit))
        // Read the body first, before any permit is taken: a client trickling its body (slow-body attack) then
        // holds only its own socket, not a slot that honest requests need. The read is cached for the handler,
        // and a body that is too big or malformed fails there, as before.
        if (!SAFE_METHODS.has(request.method)) {
          const arrived = yield* request.arrayBuffer.pipe(
            Effect.as(true),
            Effect.timeoutOrElse({ duration: BODY_TIMEOUT, orElse: () => Effect.succeed(false) }),
            Effect.catchCause(() => Effect.succeed(true)),
            maxBody
          )
          if (!arrived) return HttpServerResponse.jsonUnsafe({ message: "The request took too long to arrive." }, { status: 408, headers: { connection: "close" } })
        }
        if (inFlight >= MAX_IN_FLIGHT) return busyResponse(new Overloaded("The server is busy", 2))
        inFlight++
        const client = request.headers["cookie"] ?? request.headers["authorization"] ?? Option.getOrElse(request.remoteAddress, () => "?")
        const limited = maxBody(httpEffect)
        const gated = SYNC_OR_EXPORT.test(path) ? heavyPerClient(client, heavy.run(limited)) : limited
        const ai = AI_PATH.test(path)
        const timed = gated.pipe(Effect.timeoutOrElse({ duration: ai ? AI_REQUEST_TIMEOUT : REQUEST_TIMEOUT, orElse: () => Effect.succeed(busyResponse(new Overloaded("That took too long", 5))) }))
        // A client that goes away must stop an AI call at once, or we pay for an answer nobody sees. (This
        // middleware runs uninterruptibly, which would hold the disconnect back until the answer arrived.)
        const response = yield* (ai ? Effect.interruptible(timed) : timed).pipe(
          Effect.catchDefect((d) => (d instanceof Overloaded ? Effect.succeed(busyResponse(d)) : Effect.die(d))),
          Effect.ensuring(Effect.sync(() => { inFlight-- }))
        )
        const https = originOf(request, publicUrl).startsWith("https:")
        const missing = Object.entries(defaults(https)).filter(([k]) => response.headers[k] === undefined)
        return missing.length === 0 ? response : HttpServerResponse.setHeaders(response, Object.fromEntries(missing))
      })
  }),
  { global: true }
)
