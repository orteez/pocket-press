import {
  escapeHtml, links, renderFeed, renderIndexPage, renderNotFoundPage, renderPostPage, renderSeriesPage, themeCss, excerpt, type BlogInfo, type SeriesPlace
} from "@pocketpress/renderer"
import { makeGate } from "./overload.ts"
import { isServableHandle, tagSlug, type ThemeId } from "@pocketpress/schema"
import { Config, Context, Effect, Layer, Option } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { createHash } from "node:crypto"
import { originOf } from "./auth.ts"
import { Moderation } from "./Moderation.ts"
import { Publishing, type Published } from "./Publishing.ts"

/**
 * Where blogs live. With BLOG_DOMAIN (e.g. `pocketpress.blog`, or `http://lvh.me:8787` to try it
 * locally) each blog is `https://<handle>.<BLOG_DOMAIN>`, which needs a wildcard DNS record and
 * certificate pointing at this server. Without it, blogs are served from this server at
 * `/@<handle>`, which needs nothing set up.
 */
export interface BlogAddressShape {
  /** The blog's home URL, without a trailing slash. */
  readonly urlFor: (handle: string, request: HttpServerRequest.HttpServerRequest) => string
  /** The handle a request's Host names, when it's a blog subdomain. */
  readonly handleFromHost: (host: string | undefined) => string | undefined
  /** The subdomain label the app itself is served on under BLOG_DOMAIN (if any); no blog may take it. */
  readonly appHandle: string | undefined
  /** The app's own address, without a trailing slash (for links from public pages back to it). */
  readonly appUrl: (request: HttpServerRequest.HttpServerRequest) => string
  /** True when blogs have their own subdomains. */
  readonly subdomains: boolean
}

/** Without trailing slashes. (A regex like /\/+$/ takes quadratic time on a long run of slashes: 16 KB of them blocked the server for half a second.) */
export const trimSlashes = (s: string): string => {
  let end = s.length
  while (end > 0 && s.charCodeAt(end - 1) === 47) end--
  return s.slice(0, end)
}

export const parseBlogDomain = (raw: string): { protocol: string; host: string } | undefined => {
  const value = trimSlashes(raw.trim())
  if (!value) return undefined
  const url = URL.parse(value.includes("://") ? value : `https://${value}`)
  return url ? { protocol: url.protocol, host: url.host.toLowerCase() } : undefined
}

export class BlogAddress extends Context.Service<BlogAddress, BlogAddressShape>()("pocketpress/BlogAddress") {
  static readonly layer = Layer.effect(
    BlogAddress,
    Effect.gen(function* () {
      const publicUrl = yield* Config.option(Config.String("PUBLIC_URL"))
      const domain = parseBlogDomain(yield* Config.String("BLOG_DOMAIN").pipe(Config.withDefault("")))
      const bare = (host: string) => host.replace(/:\d+$/, "")
      // "app.pocketpress.blog" with BLOG_DOMAIN "pocketpress.blog": the app owns the label "app".
      const appHandle = (() => {
        const host = Option.isSome(publicUrl) ? parseBlogDomain(publicUrl.value)?.host : undefined
        if (!domain || !host) return undefined
        const label = host.endsWith(`.${domain.host}`) ? host.slice(0, -domain.host.length - 1) : host.endsWith(`.${bare(domain.host)}`) ? host.slice(0, -bare(domain.host).length - 1) : ""
        return label !== "" && !label.includes(".") ? label : undefined
      })()
      return BlogAddress.of({
        appHandle,
        appUrl: (request) => originOf(request, publicUrl),
        subdomains: domain !== undefined,
        urlFor: (handle, request) =>
          domain ? `${domain.protocol}//${handle}.${domain.host}` : `${originOf(request, publicUrl)}/@${handle}`,
        handleFromHost: (raw) => {
          if (!domain || !raw) return undefined
          const host = raw.split(",")[0]!.trim().toLowerCase()
          // Behind a proxy the port is usually gone; match with or without it.
          const suffixes = [`.${domain.host}`, `.${bare(domain.host)}`]
          for (const s of suffixes) {
            const h = s.includes(":") ? host : bare(host)
            if (!h.endsWith(s)) continue
            const label = h.slice(0, -s.length)
            // Names the platform's infrastructure uses never get a blog, so "docs" can; the app's own label never does.
            return isServableHandle(label) && label !== appHandle ? label : undefined
          }
          return undefined
        }
      })
    })
  )
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("base64")

/**
 * Public pages are cached briefly at the edge and revalidated by browsers (cheap 304s by ETag),
 * so an update shows up within a minute without purging anything.
 */
const CACHE_CONTROL = "public, max-age=0, s-maxage=60, stale-while-revalidate=600"

const respond = (
  request: HttpServerRequest.HttpServerRequest,
  body: string,
  o: { contentType: string; status?: number; themeId?: ThemeId }
): HttpServerResponse.HttpServerResponse => {
  const etag = `W/"${createHash("sha1").update(body).digest("base64url")}"`
  const headers: Record<string, string> = {
    "cache-control": CACHE_CONTROL,
    etag,
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin"
  }
  if (o.themeId) {
    // No scripts at all; only this page's own stylesheet.
    headers["content-security-policy"] =
      `default-src 'none'; style-src 'sha256-${sha256(themeCss(o.themeId))}'; img-src 'self' https: data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`
  }
  const status = o.status ?? 200
  if (status === 200 && request.headers["if-none-match"]?.split(",").some((t) => t.trim() === etag)) {
    return HttpServerResponse.empty({ status: 304, headers })
  }
  return HttpServerResponse.text(body, { status, contentType: o.contentType, headers })
}

const HTML = "text/html; charset=utf-8"
const FEED_SIZE = 20

const notFound = (request: HttpServerRequest.HttpServerRequest, message = "No blog here.") =>
  HttpServerResponse.text(message, { status: 404, headers: { "cache-control": CACHE_CONTROL, "x-content-type-options": "nosniff" } })

/** What a taken-down blog answers: 410 Gone, uncacheable by search engines. */
const takenDown = (request: HttpServerRequest.HttpServerRequest) =>
  HttpServerResponse.text("This blog is no longer available.", {
    status: 410, headers: { "cache-control": "no-store", "x-robots-tag": "noindex", "x-content-type-options": "nosniff" }
  })

/** Render one blog request: `rest` is the path inside the blog ("/", "/slug", "/tags/x", "/feed.xml"). */
const renderBlog = Effect.fnUntraced(function* (handle: string, rest: string) {
  const request = yield* HttpServerRequest.HttpServerRequest
  const publishing = yield* Publishing
  const address = yield* BlogAddress
  const found = yield* publishing.blogByHandle(handle)
  if (Option.isNone(found)) return notFound(request)
  const { userId, blog: settings } = found.value
  // A blog an admin took down: gone from the web for readers and search engines, nothing kept private about why.
  if (yield* (yield* Moderation).isTakenDown(userId)) return takenDown(request)
  const path = trimSlashes(rest) || "/"
  const blog: BlogInfo = {
    title: settings.title, description: settings.description, url: address.urlFor(handle, request),
    reportUrl: `${address.appUrl(request)}/report?blog=${encodeURIComponent(handle)}${path === "/" ? "" : `&page=${encodeURIComponent(path.slice(1))}`}`
  }
  const theme = settings.themeId

  const live = yield* publishing.listLive(userId)
  const entry = (p: Published) => ({
    title: p.publication.title, slug: p.publication.slug, excerpt: excerpt(p.revision.blocks), publishedAt: p.publication.publishedAt
  })
  const allSeries = yield* publishing.listSeries(userId)
  /** A series' live posts in reading order: oldest first. */
  const partsOf = (seriesId: string) =>
    live.filter((p) => p.publication.seriesId === seriesId).sort((a, b) => a.publication.publishedAt.localeCompare(b.publication.publishedAt))
  const page404 = () => respond(request, renderNotFoundPage({ themeId: theme, blog }), { contentType: HTML, status: 404, themeId: theme })

  if (path === "/") {
    // A series with nothing live isn't shown.
    const series = allSeries.flatMap((s) => {
      const postCount = partsOf(s.seriesId).length
      return postCount > 0 ? [{ title: s.title, slug: s.slug, description: s.description, postCount }] : []
    })
    return respond(request, renderIndexPage({ themeId: theme, blog, posts: live.map(entry), series }), { contentType: HTML, themeId: theme })
  }

  if (path === "/feed.xml") {
    const posts = live.slice(0, FEED_SIZE).map((p) => ({ ...p.publication, blocks: p.revision.blocks }))
    const updatedAt = live.map((p) => p.publication.updatedAt).sort().at(-1)
    return respond(request, renderFeed({ blog, posts, ...(updatedAt ? { updatedAt } : {}) }), { contentType: "application/rss+xml; charset=utf-8" })
  }

  if (path === "/robots.txt") {
    return respond(request, `User-agent: *\nAllow: /\nSitemap: ${links(blog).home}sitemap.xml\n`, { contentType: "text/plain; charset=utf-8" })
  }

  if (path === "/sitemap.xml") {
    const l = links(blog)
    const url = (loc: string, lastmod?: string) => `<url><loc>${escapeHtml(loc)}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ""}</url>`
    const urls = [
      url(l.home),
      ...allSeries.filter((s) => partsOf(s.seriesId).length > 0).map((s) => url(l.series(s.slug))),
      ...live.map((p) => url(l.post(p.publication.slug), p.publication.updatedAt))
    ]
    return respond(
      request,
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`,
      { contentType: "application/xml; charset=utf-8" }
    )
  }

  const segments = path.slice(1).split("/").map((s) => {
    try {
      return decodeURIComponent(s)
    } catch {
      return ""
    }
  })

  if (segments.length === 2 && segments[0] === "tags") {
    const slug = tagSlug(segments[1]!)
    const tagged = live.filter((p) => p.revision.tags.some((t) => tagSlug(t) === slug))
    const name = tagged[0]?.revision.tags.find((t) => tagSlug(t) === slug)
    if (!name) return page404()
    return respond(request, renderIndexPage({ themeId: theme, blog, posts: tagged.map(entry), tag: name }), { contentType: HTML, themeId: theme })
  }

  if (segments.length === 2 && segments[0] === "series") {
    const found = yield* publishing.seriesBySlug(userId, segments[1]!)
    if (Option.isNone(found)) return page404()
    const parts = partsOf(found.value.seriesId)
    if (parts.length === 0) return page404()
    return respond(
      request,
      renderSeriesPage({ themeId: theme, blog, series: found.value, posts: parts.map(entry) }),
      { contentType: HTML, themeId: theme }
    )
  }

  if (segments.length === 1) {
    const post = yield* publishing.liveBySlug(userId, segments[0]!)
    if (Option.isNone(post)) return page404()
    const { publication: pub, revision } = post.value
    const themeId = pub.themeId ?? theme
    const seriesRecord = allSeries.find((s) => s.seriesId === pub.seriesId)
    const parts = seriesRecord ? partsOf(seriesRecord.seriesId) : []
    const at = parts.findIndex((p) => p.publication.postId === pub.postId)
    const pick = (p: Published | undefined) => (p ? { title: p.publication.title, slug: p.publication.slug } : undefined)
    const previous = pick(parts[at - 1])
    const next = pick(parts[at + 1])
    const place: SeriesPlace | undefined = seriesRecord && at >= 0
      ? { title: seriesRecord.title, slug: seriesRecord.slug, number: at + 1, total: parts.length, ...(previous ? { previous } : {}), ...(next ? { next } : {}) }
      : undefined
    const html = renderPostPage({
      themeId, blog,
      post: { title: pub.title, slug: pub.slug, tags: pub.tags, blocks: revision.blocks, publishedAt: pub.publishedAt, updatedAt: pub.updatedAt },
      ...(place ? { series: place } : {})
    })
    return respond(request, html, { contentType: HTML, themeId })
  }

  return page404()
})

/** Public pages are rendered on every view (no server cache), which blocks the event loop for as long as the post is long. A few at a time; the rest wait briefly or get a 503 and Retry-After. */
const renderGate = makeGate(4, 40, "page views")
export const serveBlog = (handle: string, rest: string) => renderGate.run(renderBlog(handle, rest))

/** `/@handle/...` on this server. With blog subdomains it redirects there instead. */
const PathRoute = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest
  const address = yield* BlogAddress
  const pathname = URL.parse(request.url, "http://x")?.pathname ?? "/"
  const m = /^\/@([^/]+)(\/.*)?$/.exec(pathname)
  const handle = m?.[1]?.toLowerCase()
  // Servable, not "claimable": an admin's `docs` blog must be reachable here too.
  if (!handle || !isServableHandle(handle)) return notFound(request)
  if (address.subdomains) {
    return HttpServerResponse.redirect(`${address.urlFor(handle, request)}${m?.[2] ?? "/"}`, { status: 301 })
  }
  // `/@amy` and `/@amy/` are the same page; canonical links use the bare form for the home page.
  return yield* serveBlog(handle, m?.[2] ?? "/")
})

/**
 * Requests to a blog subdomain never reach the writer app or the API: everything on that host
 * is the blog. (The session cookie is set without a Domain, so blogs never see it either.)
 */
const SubdomainMiddleware = HttpRouter.middleware(
  Effect.gen(function* () {
    const address = yield* BlogAddress
    const context = yield* Effect.context<Publishing | BlogAddress | Moderation>()
    return (httpEffect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const handle = address.handleFromHost(request.headers["x-forwarded-host"] ?? request.headers.host ?? URL.parse(request.originalUrl)?.host)
        if (handle === undefined) return yield* httpEffect
        if (request.method !== "GET" && request.method !== "HEAD") {
          return HttpServerResponse.text("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } })
        }
        const pathname = URL.parse(request.url, "http://x")?.pathname ?? "/"
        return yield* serveBlog(handle, pathname).pipe(Effect.provideContext(context))
      })
  }),
  { global: true }
)

/** Public blog pages. Needs Publishing and BlogAddress. */
export const BlogRoutes = Layer.mergeAll(
  HttpRouter.use(Effect.fnUntraced(function* (router) {
    // Route handlers run per request; give them the services as they are now.
    const context = yield* Effect.context<Publishing | BlogAddress | Moderation>()
    const handler = PathRoute.pipe(Effect.provideContext(context))
    yield* router.add("GET", "/@:handle", handler)
    yield* router.add("GET", "/@:handle/*", handler)
  })),
  SubdomainMiddleware
)

