import { ByteSize, Config, Effect, Option } from "effect"
import { HttpIncomingMessage, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { originOf } from "./auth.ts"

/**
 * Cross-site writes. The session cookie is SameSite=Lax, which still rides along on requests from
 * other pages on the same site (a blog on a sibling subdomain, say). A browser says where a write
 * came from in `Origin`, so a state-changing /api request whose Origin isn't this server is refused.
 * Requests with no Origin (tests, curl, server-to-server) carry no ambient browser cookie risk.
 * Sign in with Apple posts the browser back from appleid.apple.com, and has its own state check.
 */
/** No request body is read past this. Unset, Effect reads whatever it is sent: an unsigned request could make the server buffer gigabytes. */
export const MAX_BODY_BYTES = 8 * 1024 * 1024
/** Sign-in, report and OAuth requests are small forms; strangers get a far smaller limit than signed-in writers syncing posts. */
export const MAX_PUBLIC_BODY_BYTES = 32 * 1024
const isPublicForm = (path: string) => path.startsWith("/api/auth/") || path === "/report"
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

export const SecurityMiddleware = HttpRouter.middleware(
  Effect.gen(function* () {
    const publicUrl = yield* Config.option(Config.String("PUBLIC_URL"))
    return (httpEffect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const path = URL.parse(request.url, "http://x")?.pathname ?? ""
        const origin = request.headers["origin"]
        if (origin !== undefined && !SAFE_METHODS.has(request.method) && (path.startsWith("/api/") || path === "/report") && !OAUTH_CALLBACK.test(path)) {
          const own = [request.headers["host"], URL.parse(request.originalUrl)?.host, request.headers["x-forwarded-host"], Option.getOrUndefined(Option.map(publicUrl, (u) => URL.parse(u)?.host))]
          if (!isSameOrigin(origin, own)) {
            return HttpServerResponse.jsonUnsafe({ message: "Cross-site request refused." }, { status: 403 })
          }
        }
        const response = yield* Effect.provideService(httpEffect, HttpIncomingMessage.MaxBodySize, ByteSize.bytes(isPublicForm(path) ? MAX_PUBLIC_BODY_BYTES : MAX_BODY_BYTES))
        const https = originOf(request, publicUrl).startsWith("https:")
        const missing = Object.entries(defaults(https)).filter(([k]) => response.headers[k] === undefined)
        return missing.length === 0 ? response : HttpServerResponse.setHeaders(response, Object.fromEntries(missing))
      })
  }),
  { global: true }
)
