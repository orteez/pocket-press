import {
  escapeHtml, links, renderFeed, renderIndexPage, renderNotFoundPage, renderPostPage, renderSeriesPage, themeCss, excerpt, type BlogInfo, type SeriesPlace
} from "@pocketpress/renderer"
import { makeGate } from "./overload.ts"
import { imageIdOf, isServableHandle, tagSlug, type BlogSettings, type ResolvedBlock, type ThemeId } from "@pocketpress/schema"
import { Config, Context, Effect, Layer, Option } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { createHash } from "node:crypto"
import { originOf } from "./auth.ts"
import { ImageFiles } from "./ImageFiles.ts"
import { hostName, isInternalHost, requestHost } from "./hosts.ts"
import { Moderation } from "./Moderation.ts"
import { BlogCache, blogCacheOptions } from "./BlogCache.ts"
import { Publishing, type Published, type SeriesRecord } from "./Publishing.ts"
import { Mailer } from "./Mailer.ts"
import { MailStore } from "./MailStore.ts"
import { signUp } from "./subscribe.ts"
import { Subscribers } from "./Subscribers.ts"
import { looksLikeBot, sourceOf, ViewCounter } from "./Views.ts"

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
  /** The app's own host name, from PUBLIC_URL. Undefined when that isn't set: then no host can be called unknown. */
  readonly appHost: string | undefined
  /** True when a request's Host is neither the app's, nor a blog's, nor one only our own network can use. */
  readonly isUnknownHost: (host: string | undefined) => boolean
  /** The subdomain label the app itself is served on under BLOG_DOMAIN (if any); no blog may take it. */
  readonly appHandle: string | undefined
  /** The app's own address, without a trailing slash (for links from public pages back to it). */
  readonly appUrl: (request: HttpServerRequest.HttpServerRequest) => string
  /** The host this blog's own links are on, from configuration only (never from a request's headers). */
  readonly ownHost: (handle: string) => string | undefined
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
      const domainName = hostName(domain?.host)
      const appHost = Option.isSome(publicUrl) ? hostName(parseBlogDomain(publicUrl.value)?.host) : undefined
      /** What comes before BLOG_DOMAIN in a host name, whatever the port: behind a proxy it is usually gone. */
      const labelOf = (name: string | undefined) =>
        name !== undefined && domainName !== undefined && name.endsWith(`.${domainName}`) ? name.slice(0, -domainName.length - 1) : undefined
      // "app.pocketpress.blog" with BLOG_DOMAIN "pocketpress.blog": the app owns the label "app".
      const appLabel = labelOf(appHost)
      const appHandle = appLabel !== undefined && !appLabel.includes(".") ? appLabel : undefined
      const handleFromHost = (raw: string | undefined) => {
        const label = labelOf(hostName(raw))
        // Names the platform's infrastructure uses never get a blog, so "docs" can; the app's own label never does.
        return label !== undefined && isServableHandle(label) && label !== appHandle ? label : undefined
      }
      return BlogAddress.of({
        appHost,
        appHandle,
        handleFromHost,
        isUnknownHost: (raw) => {
          const name = hostName(raw)
          // No PUBLIC_URL: we can't tell our own address from a stranger's. No Host at all (an HTTP/1.0 probe): it names nobody.
          if (appHost === undefined || name === undefined) return false
          return name !== appHost && !isInternalHost(name) && handleFromHost(raw) === undefined
        },
        appUrl: (request) => originOf(request, publicUrl),
        subdomains: domain !== undefined,
        ownHost: (handle) =>
          domain ? `${handle}.${domain.host}` : Option.isSome(publicUrl) ? parseBlogDomain(publicUrl.value)?.host : undefined,
        urlFor: (handle, request) =>
          domain ? `${domain.protocol}//${handle}.${domain.host}` : `${originOf(request, publicUrl)}/@${handle}`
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

const HTML = "text/html; charset=utf-8"
/** Items in the RSS feed. */
const FEED_SIZE = 20
/** Posts on one page of the home page, a tag page or a series page; older ones are behind "Older posts" links. */
export const PAGE_SIZE = 250
/** Newest live posts a blog's lists, sitemap and series are built from. A post beyond this is still served at its own address. */
export const MAX_LISTED_POSTS = 5000
/** Longest path (after the handle) that can name anything; longer ones are "not found" without looking. */
const MAX_PATH = 1024

/** A finished response body with its headers, as kept in the cache. */
interface Rendered {
  readonly status: number
  readonly contentType: string
  readonly body: Buffer
  readonly headers: Readonly<Record<string, string>>
  readonly etag: string
  /** Set on a post's page: the post a view of it counts for. */
  readonly postId?: string
}

/** The theme a page was drawn with, and the blog's tweaks to it. */
interface Look {
  readonly themeId: ThemeId
  readonly tweaks: BlogSettings["tweaks"]
}

// No scripts at all; only this page's own stylesheet, and pictures from the places named. Hashed
// from the stylesheet itself, so one blog's colours can never put another's hash on a page.
// `form`: the page has the sign-up form, which may post only to the blog it's on.
const cspOf = ({ themeId, tweaks }: Look, form = false, images: ReadonlyArray<string> = []) =>
  `default-src 'none'; style-src 'sha256-${sha256(themeCss(themeId, tweaks))}'; img-src ${["'self'", ...images, "data:"].join(" ")}; base-uri 'none'; form-action ${form ? "'self'" : "'none'"}; frame-ancestors 'none'`

/**
 * Where a post's pictures may come from: our image host, and any https address only when the post
 * has a picture that lives elsewhere (an imported one).
 */
const imageSources = (blocks: ReadonlyArray<ResolvedBlock>, base: string | undefined): Array<string> => {
  const pictures = blocks.filter((b) => b.type === "image")
  if (pictures.length === 0) return []
  const origin = base === undefined ? undefined : URL.parse(base)?.origin
  return [
    ...(origin && pictures.some((b) => imageIdOf(b.attrs) !== undefined) ? [origin] : []),
    ...(pictures.some((b) => imageIdOf(b.attrs) === undefined) ? ["https:"] : [])
  ]
}

const render = (body: string, o: { contentType: string; status?: number; look?: Look; form?: boolean; images?: ReadonlyArray<string> }): Rendered => {
  const buf = Buffer.from(body, "utf8")
  const etag = `W/"${createHash("sha1").update(buf).digest("base64url")}"`
  const headers: Record<string, string> = {
    "cache-control": CACHE_CONTROL,
    etag,
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin"
  }
  if (o.look) headers["content-security-policy"] = cspOf(o.look, o.form, o.images)
  return { status: o.status ?? 200, contentType: o.contentType, body: buf, headers, etag }
}

const respond = (request: HttpServerRequest.HttpServerRequest, r: Rendered): HttpServerResponse.HttpServerResponse => {
  if (r.status === 200 && request.headers["if-none-match"]?.split(",").some((t) => t.trim() === r.etag)) {
    return HttpServerResponse.empty({ status: 304, headers: r.headers })
  }
  return HttpServerResponse.uint8Array(r.body, { status: r.status, contentType: r.contentType, headers: r.headers })
}

const notFound = (request: HttpServerRequest.HttpServerRequest, message = "No blog here.") =>
  HttpServerResponse.text(message, { status: 404, headers: { "cache-control": CACHE_CONTROL, "x-content-type-options": "nosniff" } })

/** Never cached, so an address that starts working works at once. */
const unknownHost = HttpServerResponse.text("Nothing is served at this address.", {
  status: 404, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" }
})

/** What a taken-down blog answers: 410 Gone, uncacheable by search engines. */
const takenDown = (request: HttpServerRequest.HttpServerRequest) =>
  HttpServerResponse.text("This blog is no longer available.", {
    status: 410, headers: { "cache-control": "no-store", "x-robots-tag": "noindex", "x-content-type-options": "nosniff" }
  })

interface Identity {
  readonly userId: string
  readonly blog: BlogSettings
  readonly takenDown: boolean
}

interface ListedPost {
  readonly postId: string
  readonly title: string
  readonly slug: string
  readonly excerpt: string
  readonly publishedAt: string
  readonly updatedAt: string
  readonly seriesId: string | null
  readonly tags: ReadonlyArray<string>
}

/** Everything the list-like pages need about a blog's live posts, without their text. */
interface Digest {
  /** Newest first, at most MAX_LISTED_POSTS. */
  readonly posts: ReadonlyArray<ListedPost>
  readonly bySlug: ReadonlyMap<string, ListedPost>
  readonly truncated: boolean
  readonly series: ReadonlyArray<{ readonly record: SeriesRecord; readonly parts: ReadonlyArray<ListedPost> }>
  readonly tags: ReadonlyMap<string, { readonly name: string; readonly posts: ReadonlyArray<ListedPost> }>
  readonly bytes: number
}

const buildDigest = (live: ReadonlyArray<Published>, allSeries: ReadonlyArray<SeriesRecord>): Digest => {
  let bytes = 1000
  const posts = live.map((p): ListedPost => {
    const e: ListedPost = {
      postId: p.publication.postId, title: p.publication.title, slug: p.publication.slug, excerpt: excerpt(p.revision.blocks),
      publishedAt: p.publication.publishedAt, updatedAt: p.publication.updatedAt, seriesId: p.publication.seriesId, tags: p.publication.tags
    }
    bytes += 2 * (e.title.length + e.slug.length + e.excerpt.length + e.tags.join("").length) + 400
    return e
  })
  const bySlug = new Map(posts.map((p) => [p.slug, p]))
  const tags = new Map<string, { name: string; posts: Array<ListedPost> }>()
  for (const p of posts) {
    const seen = new Set<string>()
    for (const t of p.tags) {
      const slug = tagSlug(t)
      if (!slug || seen.has(slug)) continue
      seen.add(slug)
      const found = tags.get(slug)
      if (found) found.posts.push(p)
      else tags.set(slug, { name: t, posts: [p] })
    }
  }
  const series = allSeries.map((record) => ({
    record,
    parts: posts.filter((p) => p.seriesId === record.seriesId).sort((a, b) => a.publishedAt.localeCompare(b.publishedAt))
  }))
  return { posts, bySlug, truncated: live.length >= MAX_LISTED_POSTS, series, tags, bytes: bytes + posts.length * 100 }
}

const caches = new WeakMap<object, BlogCache>()
const cacheFor = (publishing: object) => {
  let c = caches.get(publishing)
  if (!c) caches.set(publishing, (c = new BlogCache(blogCacheOptions())))
  return c
}

/** Which page of a list, and the page's links. */
const paginate = <A>(items: ReadonlyArray<A>, page: number, href: (page: number) => string) => {
  const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE))
  if (page > pages) return undefined
  return {
    items: items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
    pager: { page, pages, ...(page > 1 ? { newer: href(page - 1) } : {}), ...(page < pages ? { older: href(page + 1) } : {}) }
  }
}

/** `/page/N` at the end of a path: N is 2 or more, in plain digits. */
const pageOf = (rest: ReadonlyArray<string>): { page: number; head: ReadonlyArray<string> } | undefined | null => {
  if (rest.length < 2 || rest[rest.length - 2] !== "page") return null
  const n = rest[rest.length - 1]!
  if (!/^[2-9]$|^[1-9][0-9]{1,5}$/.test(n)) return undefined
  return { page: Number(n), head: rest.slice(0, -2) }
}

/**
 * Count a reader opening a post, here on the server: pages carry no script, pixel or cookie. A 304
 * counts, being a returning browser. Views an edge cache answers never reach us, so aren't counted.
 */
const countView = Effect.fnUntraced(function* (request: HttpServerRequest.HttpServerRequest, userId: string, postId: string, blogUrl: string) {
  const headers = request.headers
  if (request.method !== "GET" || looksLikeBot(headers["user-agent"]) || (headers["sec-purpose"] ?? headers["purpose"])?.includes("prefetch")) return
  const counter = yield* ViewCounter
  yield* counter.record(userId, postId, sourceOf(headers["referer"], URL.parse(blogUrl)?.hostname))
})

/** Render one blog request: `rest` is the path inside the blog ("/", "/slug", "/tags/x", "/feed.xml"). */
const renderBlog = Effect.fnUntraced(function* (handle: string, rest: string) {
  const request = yield* HttpServerRequest.HttpServerRequest
  const publishing = yield* Publishing
  const address = yield* BlogAddress
  const moderation = yield* Moderation
  const imageFiles = yield* ImageFiles
  const cache = cacheFor(publishing)
  /** Readers can only join a list when the confirmation can be emailed to them. */
  const listOpen = (yield* Mailer).kind === "email"
  const handleStamp = publishing.stamp(`h:${handle}`)
  const identity = yield* cache.through(
    `i:${handle}`, handleStamp,
    Effect.gen(function* () {
      const found = yield* publishing.blogByHandle(handle)
      if (Option.isNone(found)) return null
      return { userId: found.value.userId, blog: found.value.blog, takenDown: yield* moderation.isTakenDown(found.value.userId) } satisfies Identity as Identity | null
    }),
    (i) => (i ? 1500 : 100), (i) => i === null
  )
  if (identity === null) return notFound(request)
  const { userId, blog: settings } = identity
  // A blog an admin took down: gone from the web for readers and search engines, nothing kept private about why.
  if (identity.takenDown) return takenDown(request)
  const stamp = handleStamp + publishing.stamp(`u:${userId}`)
  const origin = { url: address.urlFor(handle, request), app: address.appUrl(request) }
  const theme = settings.themeId
  const imageBase = imageFiles.enabled ? imageFiles.publicBase ?? `${origin.app}/i` : undefined
  const look = (themeId: ThemeId): Look => ({ themeId, tweaks: settings.tweaks })
  const blogFor = (canonical: string): BlogInfo => ({
    title: settings.title, description: settings.description, url: origin.url, tweaks: settings.tweaks,
    reportUrl: `${origin.app}/report?blog=${encodeURIComponent(handle)}${canonical === "/" ? "" : `&page=${encodeURIComponent(canonical.slice(1))}`}`
  })
  /** One page, kept under a key made from what it is (never from the raw path), so odd spellings of an address share one entry. */
  const page = (key: string, canonical: string, make: Effect.Effect<Rendered>) =>
    cache.through(`p:${userId}|${origin.url}|${origin.app}|${key}`, stamp, renderGate.run(make), (r) => (r ? r.body.length : 0) + 600)
  const notFoundPage = page("404", "/", Effect.sync(() =>
    render(renderNotFoundPage({ themeId: theme, blog: blogFor("/") }), { contentType: HTML, status: 404, look: look(theme) })))
  const page404 = () => Effect.map(notFoundPage, (r) => respond(request, r))
  const digest = cache.through(
    `d:${userId}`, stamp,
    Effect.gen(function* () {
      const [live, allSeries] = yield* Effect.all([publishing.listLive(userId, MAX_LISTED_POSTS), publishing.listSeries(userId)])
      return buildDigest(live, allSeries)
    }),
    (d) => d.bytes
  )
  const entry = (p: ListedPost) => ({ title: p.title, slug: p.slug, excerpt: p.excerpt, publishedAt: p.publishedAt })

  if (rest.length > MAX_PATH) return yield* page404()
  const path = rest.replace(/\/+$/, "") || "/"

  if (path === "/robots.txt") {
    return respond(request, render(`User-agent: *\nAllow: /\nSitemap: ${links(blogFor("/")).home}sitemap.xml\n`, { contentType: "text/plain; charset=utf-8" }))
  }

  const segments = path === "/" ? [] : path.slice(1).split("/").map((s) => {
    try {
      return decodeURIComponent(s)
    } catch {
      return ""
    }
  })

  if (path === "/feed.xml") {
    return respond(request, yield* page("feed", "/feed.xml", Effect.gen(function* () {
      const d = yield* digest
      const live = yield* publishing.listLive(userId, FEED_SIZE)
      const posts = live.map((p) => ({ ...p.publication, blocks: p.revision.blocks }))
      const updatedAt = d.posts.map((p) => p.updatedAt).sort().at(-1)
      return render(renderFeed({ blog: blogFor("/feed.xml"), posts, ...(imageBase ? { images: imageBase } : {}), ...(updatedAt ? { updatedAt } : {}) }), { contentType: "application/rss+xml; charset=utf-8" })
    })))
  }

  if (path === "/sitemap.xml") {
    return respond(request, yield* page("sitemap", "/sitemap.xml", Effect.gen(function* () {
      const d = yield* digest
      const l = links(blogFor("/sitemap.xml"))
      const url = (loc: string, lastmod?: string) => `<url><loc>${escapeHtml(loc)}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ""}</url>`
      const urls = [
        url(l.home),
        ...d.series.filter((s) => s.parts.length > 0).map((s) => url(l.series(s.record.slug))),
        ...d.posts.map((p) => url(l.post(p.slug), p.updatedAt))
      ]
      return render(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`, { contentType: "application/xml; charset=utf-8" })
    })))
  }

  const paged = pageOf(segments)
  if (paged === undefined) return yield* page404()
  const pageNo = paged?.page ?? 1
  const head = paged ? paged.head : segments
  const keyOf = (name: string) => (pageNo > 1 ? `${name}#${pageNo}` : name)

  if (head.length === 0) {
    const d = yield* digest
    const l = links(blogFor("/"))
    const shown = paginate(d.posts, pageNo, (n) => (n === 1 ? l.home : `${l.home}page/${n}`))
    if (!shown) return yield* page404()
    return respond(request, yield* page(keyOf("home"), "/", Effect.sync(() => {
      // A series with nothing live isn't shown.
      const series = d.series.flatMap((s) => (s.parts.length > 0 ? [{ title: s.record.title, slug: s.record.slug, description: s.record.description, postCount: s.parts.length }] : []))
      return render(renderIndexPage({ themeId: theme, blog: blogFor("/"), posts: shown.items.map(entry), series, pager: shown.pager }), { contentType: HTML, look: look(theme) })
    })))
  }

  if (head.length === 2 && head[0] === "tags") {
    const d = yield* digest
    const found = d.tags.get(tagSlug(head[1]!))
    if (!found) return yield* page404()
    const canonical = `/tags/${tagSlug(head[1]!)}`
    const l = links(blogFor(canonical))
    const shown = paginate(found.posts, pageNo, (n) => (n === 1 ? l.tag(found.name) : `${l.tag(found.name)}/page/${n}`))
    if (!shown) return yield* page404()
    return respond(request, yield* page(keyOf(`tag:${tagSlug(head[1]!)}`), canonical, Effect.sync(() =>
      render(renderIndexPage({ themeId: theme, blog: blogFor(canonical), posts: shown.items.map(entry), tag: found.name, pager: shown.pager }), { contentType: HTML, look: look(theme) }))))
  }

  if (head.length === 2 && head[0] === "series") {
    const d = yield* digest
    const found = d.series.find((s) => s.record.slug === head[1])
    if (!found || found.parts.length === 0) return yield* page404()
    const canonical = `/series/${encodeURIComponent(found.record.slug)}`
    const l = links(blogFor(canonical))
    const shown = paginate(found.parts, pageNo, (n) => (n === 1 ? l.series(found.record.slug) : `${l.series(found.record.slug)}/page/${n}`))
    if (!shown) return yield* page404()
    return respond(request, yield* page(keyOf(`series:${found.record.slug}`), canonical, Effect.sync(() =>
      render(renderSeriesPage({ themeId: theme, blog: blogFor(canonical), series: found.record, posts: shown.items.map(entry), pager: shown.pager }), { contentType: HTML, look: look(theme) }))))
  }

  if (!paged && segments.length === 1) {
    const slug = segments[0]!
    const d = yield* digest
    // A slug the digest doesn't list doesn't exist (unless the digest was cut short): no store lookup for a 404.
    if (!d.bySlug.has(slug) && !d.truncated) return yield* page404()
    const canonical = `/${encodeURIComponent(slug)}`
    const rendered = yield* page(`post:${slug}`, canonical, Effect.gen(function* () {
      const post = yield* publishing.liveBySlug(userId, slug)
      if (Option.isNone(post)) return undefined as unknown as Rendered
      const { publication: pub, revision } = post.value
      const themeId = pub.themeId ?? theme
      const group = pub.seriesId ? d.series.find((s) => s.record.seriesId === pub.seriesId) : undefined
      const at = group ? group.parts.findIndex((p) => p.postId === pub.postId) : -1
      const pick = (p: ListedPost | undefined) => (p ? { title: p.title, slug: p.slug } : undefined)
      const previous = pick(group?.parts[at - 1])
      const next = pick(group?.parts[at + 1])
      const place: SeriesPlace | undefined = group && at >= 0
        ? { title: group.record.title, slug: group.record.slug, number: at + 1, total: group.parts.length, ...(previous ? { previous } : {}), ...(next ? { next } : {}) }
        : undefined
      const html = renderPostPage({
        themeId, blog: blogFor(canonical),
        post: { title: pub.title, slug: pub.slug, tags: pub.tags, blocks: revision.blocks, publishedAt: pub.publishedAt, updatedAt: pub.updatedAt },
        ...(place ? { series: place } : {}),
        ...(imageBase ? { images: imageBase } : {}),
        // A path, not an address: it stays on whichever host and scheme the reader came in on.
        ...(listOpen ? { subscribe: { action: address.subdomains ? "/subscribe" : `/@${handle}/subscribe`, privacyUrl: `${origin.app}/privacy` } } : {})
      })
      return { ...render(html, { contentType: HTML, look: look(themeId), form: listOpen, images: imageSources(revision.blocks, imageBase) }), postId: pub.postId }
    }))
    if (!rendered) return yield* page404()
    if (rendered.postId) yield* countView(request, userId, rendered.postId, origin.url)
    return respond(request, rendered)
  }

  return yield* page404()
})

/** Rendering a page blocks the event loop for as long as the post is long. Cache hits skip this; misses go a few at a time, and the rest wait briefly or get a 503 and Retry-After. */
const renderGate = makeGate(4, 40, "page views")
export const serveBlog = (handle: string, rest: string) => renderBlog(handle, rest)

type BlogServices = Publishing | BlogAddress | Moderation | Mailer | MailStore | Subscribers | ViewCounter | ImageFiles
const takeSignUp = (handle: string) => signUp(handle, (look) => cspOf(look))

/** `POST /@handle/subscribe`, for blogs without their own subdomain. */
const PathSignUp = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest
  const address = yield* BlogAddress
  const handle = /^\/@([^/]+)\/subscribe$/.exec(URL.parse(request.url, "http://x")?.pathname ?? "")?.[1]?.toLowerCase()
  if (!handle || !isServableHandle(handle) || address.subdomains) return notFound(request)
  return yield* takeSignUp(handle)
})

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
 * Nor does a host that isn't ours, such as a stranger's domain pointed here: it gets a plain 404. Only
 * the health check answers on any name, because a host's prober uses its own.
 */
const HostMiddleware = HttpRouter.middleware(
  Effect.gen(function* () {
    const address = yield* BlogAddress
    const context = yield* Effect.context<BlogServices>()
    return (httpEffect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const host = requestHost(request)
        const handle = address.handleFromHost(host)
        const pathname = URL.parse(request.url, "http://x")?.pathname ?? "/"
        if (handle === undefined) return address.isUnknownHost(host) && pathname !== "/healthz" ? unknownHost : yield* httpEffect
        // The one thing a reader may send a blog.
        if (request.method === "POST" && pathname === "/subscribe") return yield* takeSignUp(handle).pipe(Effect.provideContext(context))
        if (request.method !== "GET" && request.method !== "HEAD") {
          return HttpServerResponse.text("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } })
        }
        return yield* serveBlog(handle, pathname).pipe(Effect.provideContext(context))
      })
  }),
  { global: true }
)

/** Public blog pages and their sign-up form. Needs Publishing, BlogAddress, Moderation, Subscribers, MailStore and a Mailer. */
export const BlogRoutes = Layer.mergeAll(
  HttpRouter.use(Effect.fnUntraced(function* (router) {
    // Route handlers run per request; give them the services as they are now.
    const context = yield* Effect.context<BlogServices>()
    const handler = PathRoute.pipe(Effect.provideContext(context))
    yield* router.add("POST", "/@:handle/subscribe", PathSignUp.pipe(Effect.provideContext(context)))
    yield* router.add("GET", "/@:handle", handler)
    yield* router.add("GET", "/@:handle/*", handler)
  })),
  HostMiddleware
)

