import { Effect } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { ImageFiles, MEMORY_UPLOAD_PATH } from "./ImageFiles.ts"
import { makeClientIp } from "./limits.ts"
import { makeLimiter } from "./rateLimit.ts"

/** A stored file's own name: an image id, or its small copy. */
const KEY = /^img_[A-Za-z0-9_-]{16,40}(-s)?$/

const keyOf = (url: string, prefix: string) => {
  const parsed = URL.parse(url, "http://x")
  const key = parsed?.pathname.startsWith(prefix) ? parsed.pathname.slice(prefix.length) : ""
  return KEY.test(key) ? { key, query: parsed!.searchParams } : undefined
}

const plain = (status: number, message: string) =>
  HttpServerResponse.text(message, { status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } })

/** Requests per minute from one address: a long post's pictures, many times over. */
export const IMAGE_FILE_REQUESTS_PER_MINUTE = 1200

/**
 * What R2 does, for the in-memory store: takes a signed upload and serves the file. With R2 (or
 * pictures off) both addresses answer 404.
 */
export const ImageFileRoutes = HttpRouter.use(Effect.fnUntraced(function* (router) {
  const { memory } = yield* ImageFiles
  const clientIp = yield* makeClientIp
  const limiter = makeLimiter(IMAGE_FILE_REQUESTS_PER_MINUTE, 60_000)
  /** Anyone can reach these two, so each address gets so many a minute. */
  const limited = <E, R>(handle: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
    Effect.gen(function* () {
      const wait = limiter.take(yield* clientIp)
      return wait > 0 ? HttpServerResponse.setHeader(plain(429, "Too many requests."), "retry-after", String(wait)) : yield* handle
    })
  yield* router.add("PUT", `${MEMORY_UPLOAD_PATH}*`, limited(Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const at = keyOf(request.url, MEMORY_UPLOAD_PATH)
    if (!memory || !at) return plain(404, "Not found")
    const arrived = yield* request.arrayBuffer.pipe(Effect.orElseSucceed(() => undefined))
    if (!arrived) return plain(413, "That file is too big.")
    const body = new Uint8Array(arrived)
    const result = memory.put(at.key, at.query, request.headers["content-type"] ?? "", body)
    return result === "stored" ? HttpServerResponse.empty({ status: 200 })
      : result === "full" ? plain(503, "Picture storage is full.")
      : plain(403, "This upload address isn't valid.")
  })))
  yield* router.add("GET", "/i/*", limited(Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const at = keyOf(request.url, "/i/")
    const file = at && memory?.get(at.key)
    if (!file) return plain(404, "Not found")
    return HttpServerResponse.uint8Array(file.body, {
      contentType: file.type,
      headers: {
        "cache-control": "public, max-age=31536000, immutable",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'"
      }
    })
  })))
}))
