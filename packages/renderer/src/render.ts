import { IMAGE_SMALL_SIDE, imageIdOf, imageUrl, tagSlug, type ResolvedBlock, type TextRun, type ThemeId, type Tweaks } from "@pocketpress/schema"
import { themeCss } from "./themes.ts"

/**
 * Block tree + theme -> HTML (README §5 `packages/renderer`). Pure string building with no DOM,
 * so the server renders public pages with it and the writer uses it for the theme preview.
 * Pages carry no JavaScript.
 */

export const escapeHtml = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;")

/** Only web and mail links survive; anything else (javascript:, data:, ...) is dropped. */
export const safeHref = (href: string): string | null => {
  const h = href.trim()
  if (/^(https?:|mailto:)/i.test(h)) return h
  if (/^\/[\\]/.test(h)) return null
  if (/^(\/(?!\/)|#)/.test(h)) return h
  if (/^[a-z][a-z0-9+.-]*:/i.test(h) || h.startsWith("//")) return null
  return h ? `https://${h}` : null
}

const runHtml = (run: TextRun): string => {
  let html = escapeHtml(run.text)
  for (const m of run.marks ?? []) {
    if (m.type === "bold") html = `<strong>${html}</strong>`
    else if (m.type === "italic") html = `<em>${html}</em>`
    else if (m.type === "code") html = `<code>${html}</code>`
    else if (m.type === "link") {
      const href = safeHref(m.href)
      if (href) html = `<a href="${escapeHtml(href)}" rel="nofollow ugc">${html}</a>`
    }
  }
  return html
}

const runsHtml = (runs: ReadonlyArray<TextRun>): string => runs.map(runHtml).join("")

/** Split runs at newlines, keeping each piece's marks, so a bold or link run that spans two items stays balanced. */
const linesOf = (runs: ReadonlyArray<TextRun>): Array<Array<TextRun>> => {
  const lines: Array<Array<TextRun>> = [[]]
  for (const run of runs) {
    run.text.split("\n").forEach((piece, i) => {
      if (i > 0) lines.push([])
      if (piece) lines[lines.length - 1]!.push({ ...run, text: piece })
    })
  }
  return lines
}

const attr = (b: ResolvedBlock, key: string): unknown => b.attrs?.[key]

/** Where an uploaded picture is: a base address (both sizes), or the writer's own lookup for its preview. */
export type ImageSource = string | ((imageId: string) => string | undefined)

/** A side in pixels worth writing into a page, so nothing moves when the picture arrives. */
const side = (v: unknown): number | undefined => (typeof v === "number" && Number.isInteger(v) && v > 0 && v <= 10_000 ? v : undefined)

const imageHtml = (b: ResolvedBlock, inner: string, images: ImageSource | undefined): string => {
  const caption = inner ? `<figcaption>${inner}</figcaption>` : ""
  const id = imageIdOf(b.attrs)
  const outside = typeof attr(b, "src") === "string" ? safeHref(attr(b, "src") as string) : null
  const w = side(attr(b, "width"))
  const h = side(attr(b, "height"))
  let src: string | undefined
  let srcset = ""
  if (id === undefined) src = outside && /^https?:|^\//.test(outside) ? outside : undefined
  else if (typeof images === "function") src = images(id)
  else if (images !== undefined) {
    src = imageUrl(images, id)
    const long = Math.max(w ?? 0, h ?? 0)
    if (w && long > IMAGE_SMALL_SIDE) {
      srcset = ` srcset="${escapeHtml(`${imageUrl(images, id, true)} ${Math.round((w * IMAGE_SMALL_SIDE) / long)}w, ${src} ${w}w`)}" sizes="(max-width: 700px) 100vw, 700px"`
    }
  }
  // Nowhere to show it from (an export): the writer's caption still goes out.
  if (!src) return id !== undefined && caption ? `<figure>${caption}</figure>` : ""
  const alt = typeof attr(b, "alt") === "string" ? (attr(b, "alt") as string) : ""
  const size = w && h ? ` width="${w}" height="${h}"` : ""
  return `<figure><img src="${escapeHtml(src)}"${srcset} alt="${escapeHtml(alt)}"${size} loading="lazy">${caption}</figure>`
}

export const blockHtml = (b: ResolvedBlock, images?: ImageSource): string => {
  const inner = runsHtml(b.content)
  switch (b.type) {
    case "heading":
      return attr(b, "level") === 3 ? `<h3>${inner}</h3>` : `<h2>${inner}</h2>`
    case "quote":
      return inner ? `<blockquote><p>${inner}</p></blockquote>` : ""
    case "divider":
      return "<hr>"
    case "list": {
      const items = linesOf(b.content).map(runsHtml).filter((l) => l.replace(/<[^>]*>/g, "").trim())
      const tag = attr(b, "ordered") === true ? "ol" : "ul"
      return items.length ? `<${tag}>${items.map((i) => `<li>${i}</li>`).join("")}</${tag}>` : ""
    }
    case "image":
      return imageHtml(b, inner, images)
    default:
      return inner ? `<p>${inner.replace(/\n/g, "<br>")}</p>` : ""
  }
}

export const blocksHtml = (blocks: ReadonlyArray<ResolvedBlock>, images?: ImageSource): string => blocks.map((b) => blockHtml(b, images)).join("\n")

/** Plain text of the first words, for the index, feeds and meta descriptions. */
export const excerpt = (blocks: ReadonlyArray<ResolvedBlock>, max = 180): string => {
  let text = ""
  for (const b of blocks) {
    if (b.type === "divider" || b.type === "heading" || b.type === "image") continue
    const t = b.content.map((r) => r.text).join("").replace(/\s+/g, " ").trim()
    if (!t) continue
    text = text ? `${text} ${t}` : t
    if (text.length >= max) break
  }
  if (text.length <= max) return text
  // Cut by code point, so an emoji at the boundary is never split into a lone surrogate.
  const cut = [...text].slice(0, max).join("")
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max - 20)).trimEnd()}…`
}

/** "12 December 2026". Always UTC, so the server and every reader see the same date. */
export const formatDate = (iso: string): string =>
  new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })

export interface BlogInfo {
  /** The blog's changes to its theme. */
  readonly tweaks?: Tweaks | undefined
  readonly title: string
  readonly description: string
  /** Absolute URL of the blog's home page, without a trailing slash. */
  readonly url: string
  /** Show the small "Made with PocketPress" line (free tier). */
  readonly branding?: boolean
  /** Where a reader reports this page (the app's report form). Shown as a link in the footer. */
  readonly reportUrl?: string
}

export interface PostInfo {
  readonly title: string
  readonly slug: string
  readonly tags: ReadonlyArray<string>
  readonly blocks: ReadonlyArray<ResolvedBlock>
  readonly publishedAt: string
  readonly updatedAt?: string
}

/** Where a post sits in its series, for the note above it and the previous/next links below. */
export interface SeriesPlace {
  readonly title: string
  readonly slug: string
  /** 1-based. */
  readonly number: number
  readonly total: number
  readonly previous?: { readonly title: string; readonly slug: string }
  readonly next?: { readonly title: string; readonly slug: string }
}

export interface SeriesEntry {
  readonly title: string
  readonly slug: string
  readonly description: string
  readonly postCount: number
}

export const links = (blog: Pick<BlogInfo, "url">) => ({
  home: `${blog.url}/`,
  post: (slug: string) => `${blog.url}/${encodeURIComponent(slug)}`,
  series: (slug: string) => `${blog.url}/series/${encodeURIComponent(slug)}`,
  tag: (tag: string) => `${blog.url}/tags/${encodeURIComponent(tagSlug(tag))}`,
  feed: `${blog.url}/feed.xml`
})

const og = (o: { blog: BlogInfo; title: string; ogTitle?: string; ogType?: string; description: string; canonical?: string }): string => {
  if (!o.ogType) return ""
  const tags: Array<[string, string]> = [
    ["og:site_name", o.blog.title], ["og:type", o.ogType], ["og:title", o.ogTitle ?? o.title],
    ...(o.description ? [["og:description", o.description] as [string, string]] : []),
    ...(o.canonical ? [["og:url", o.canonical] as [string, string]] : [])
  ]
  return tags.map(([k, v]) => `<meta property="${k}" content="${escapeHtml(v)}">\n`).join("")
}

const page = (o: {
  themeId: ThemeId
  blog: BlogInfo
  title: string
  description: string
  canonical?: string
  /** Open Graph: the page's own title (without the blog's name) and what kind of page it is. */
  ogType?: "website" | "article"
  ogTitle?: string
  body: string
}): string => {
  const l = links(o.blog)
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(o.title)}</title>
${o.description ? `<meta name="description" content="${escapeHtml(o.description)}">\n` : ""}${o.canonical ? `<link rel="canonical" href="${escapeHtml(o.canonical)}">\n` : ""}${og(o)}<link rel="alternate" type="application/rss+xml" title="${escapeHtml(o.blog.title)}" href="${escapeHtml(l.feed)}">
<style>${themeCss(o.themeId, o.blog.tweaks)}</style>
</head>
<body>
<div class="wrap">
<header class="site"><a class="site-title" href="${escapeHtml(l.home)}">${escapeHtml(o.blog.title)}</a><a class="site-feed" href="${escapeHtml(l.feed)}">RSS</a></header>
${o.body}
<footer class="foot">© ${escapeHtml(o.blog.title)}${o.blog.branding === false ? "" : ` · Made with PocketPress`}${o.blog.reportUrl ? ` · <a href="${escapeHtml(o.blog.reportUrl)}" rel="nofollow">Report</a>` : ""}</footer>
</div>
</body>
</html>
`
}

const tagList = (blog: BlogInfo, tags: ReadonlyArray<string>) =>
  tags.length === 0
    ? ""
    : `<ul class="tags">${tags.map((t) => `<li><a href="${escapeHtml(links(blog).tag(t))}">#${escapeHtml(t)}</a></li>`).join("")}</ul>`

/**
 * A post as a file the writer keeps: the same article and stylesheet as on the blog, with nothing
 * that needs the server (no home, tag or feed links). Opens on its own from a disk.
 */
export const renderExportPage = (o: {
  themeId: ThemeId
  blogTitle?: string
  tweaks?: Tweaks | undefined
  post: Pick<PostInfo, "title" | "tags" | "blocks"> & { readonly publishedAt?: string }
}): string => {
  const { post, blogTitle } = o
  const header = blogTitle ? `<header class="site"><span class="site-title">${escapeHtml(blogTitle)}</span></header>\n` : ""
  const date = post.publishedAt ? `\n<p class="meta"><time datetime="${escapeHtml(post.publishedAt)}">${formatDate(post.publishedAt)}</time></p>` : ""
  // Anchors without an address keep the theme's tag style.
  const tags = post.tags.length > 0 ? `\n<ul class="tags">${post.tags.map((t) => `<li><a>#${escapeHtml(t)}</a></li>`).join("")}</ul>` : ""
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(post.title)}</title>
<style>${themeCss(o.themeId, o.tweaks)}</style>
</head>
<body>
<div class="wrap">
${header}<main>
<article>
<h1>${escapeHtml(post.title)}</h1>${date}
${blocksHtml(post.blocks)}${tags}
</article>
</main>
</div>
</body>
</html>
`
}

/** Where the sign-up form at the end of a post sends to. A plain form: no script. */
export interface SubscribeForm {
  readonly action: string
  readonly privacyUrl: string
}

const subscribeHtml = (f: SubscribeForm): string => `<form class="subscribe" method="post" action="${escapeHtml(f.action)}">
<label for="subscribe-email">Join the email list</label>
<div><input id="subscribe-email" type="email" name="email" required maxlength="254" autocomplete="email" placeholder="you@example.com"><button type="submit">Subscribe</button></div>
<input class="hp" name="website" tabindex="-1" autocomplete="off" aria-hidden="true">
<p>We'll email you a link to confirm. <a href="${escapeHtml(f.privacyUrl)}">Privacy</a></p>
</form>
`

export const renderPostPage = (o: { themeId: ThemeId; blog: BlogInfo; post: PostInfo; series?: SeriesPlace; images?: ImageSource; subscribe?: SubscribeForm }): string => {
  const { blog, post, series } = o
  const l = links(blog)
  const url = l.post(post.slug)
  const seriesNote = series
    ? `<p class="series-note">Part ${series.number} of ${series.total} in <a href="${escapeHtml(l.series(series.slug))}">${escapeHtml(series.title)}</a></p>\n`
    : ""
  const seriesNav = series && (series.previous || series.next)
    ? `<nav class="series-nav" aria-label="${escapeHtml(series.title)}">${
      series.previous ? `<a class="prev" href="${escapeHtml(l.post(series.previous.slug))}"><small>Previous</small>${escapeHtml(series.previous.title)}</a>` : ""
    }${
      series.next ? `<a class="next" href="${escapeHtml(l.post(series.next.slug))}"><small>Next</small>${escapeHtml(series.next.title)}</a>` : ""
    }</nav>\n`
    : ""
  const updated = post.updatedAt && formatDate(post.updatedAt) !== formatDate(post.publishedAt)
    ? ` · updated <time datetime="${escapeHtml(post.updatedAt)}">${formatDate(post.updatedAt)}</time>`
    : ""
  return page({
    themeId: o.themeId,
    blog,
    title: `${post.title} · ${blog.title}`,
    description: excerpt(post.blocks, 160),
    canonical: url,
    ogType: "article",
    ogTitle: post.title,
    body: `<main>
<article>
${seriesNote}<h1>${escapeHtml(post.title)}</h1>
<p class="meta"><time datetime="${escapeHtml(post.publishedAt)}">${formatDate(post.publishedAt)}</time>${updated}</p>
${blocksHtml(post.blocks, o.images)}
${tagList(blog, post.tags)}
${seriesNav}</article>
${o.subscribe ? subscribeHtml(o.subscribe) : ""}</main>`
  })
}

/** Older/newer links under a long list (a blog with more posts than one page shows). */
export interface Pager {
  readonly page: number
  readonly pages: number
  readonly newer?: string
  readonly older?: string
}

const pagerHtml = (p: Pager | undefined): string =>
  p && p.pages > 1
    ? `\n<nav class="pager" aria-label="Pages">${p.newer ? `<a class="newer" href="${escapeHtml(p.newer)}" rel="prev">Newer posts</a>` : ""}<span>Page ${p.page} of ${p.pages}</span>${p.older ? `<a class="older" href="${escapeHtml(p.older)}" rel="next">Older posts</a>` : ""}</nav>`
    : ""

export interface IndexEntry {
  readonly title: string
  readonly slug: string
  readonly excerpt: string
  readonly publishedAt: string
}

/** The blog's home page, or a tag's page when `tag` is given. Entries newest first. */
export const renderIndexPage = (o: {
  themeId: ThemeId
  blog: BlogInfo
  posts: ReadonlyArray<IndexEntry>
  tag?: string
  /** The blog's series, shown above the posts on the home page. */
  series?: ReadonlyArray<SeriesEntry>
  pager?: Pager
}): string => {
  const { blog } = o
  const l = links(blog)
  const heading = o.tag === undefined
    ? `<h1>${escapeHtml(blog.title)}</h1>${blog.description ? `<p class="lede">${escapeHtml(blog.description)}</p>` : ""}`
    : `<h1>#${escapeHtml(o.tag)}</h1>`
  const list = o.posts.length === 0
    ? `<p class="empty">${o.tag === undefined ? "Nothing here yet." : "No posts with this tag."}</p>`
    : `<ul class="posts">${o.posts.map((p) =>
      `<li><a class="post-link" href="${escapeHtml(l.post(p.slug))}">${escapeHtml(p.title)}</a><time datetime="${escapeHtml(p.publishedAt)}">${formatDate(p.publishedAt)}</time>${p.excerpt ? `<p>${escapeHtml(p.excerpt)}</p>` : ""}</li>`
    ).join("\n")}</ul>${pagerHtml(o.pager)}`
  const seriesList = o.tag === undefined && o.series && o.series.length > 0
    ? `<h2 class="section">Series</h2>\n<ul class="series-list">${o.series.map((s) =>
      `<li><a href="${escapeHtml(l.series(s.slug))}">${escapeHtml(s.title)}</a><span>${s.postCount} ${s.postCount === 1 ? "part" : "parts"}${s.description ? ` · ${escapeHtml(s.description)}` : ""}</span></li>`
    ).join("\n")}</ul>\n${o.posts.length > 0 ? `<h2 class="section">All posts</h2>\n` : ""}`
    : ""
  return page({
    themeId: o.themeId,
    blog,
    title: o.tag === undefined ? blog.title : `#${o.tag} · ${blog.title}`,
    description: o.tag === undefined ? blog.description : "",
    canonical: o.pager && o.pager.page > 1 ? `${o.tag === undefined ? l.home.replace(/\/$/, "") : l.tag(o.tag)}/page/${o.pager.page}` : o.tag === undefined ? l.home : l.tag(o.tag),
    ogType: "website",
    body: `<main class="index">\n${heading}\n${seriesList}${list}\n</main>`
  })
}

/** A series' page: its description and its posts in reading order (oldest first). */
export const renderSeriesPage = (o: {
  themeId: ThemeId
  blog: BlogInfo
  series: { readonly title: string; readonly slug: string; readonly description: string }
  posts: ReadonlyArray<IndexEntry>
  pager?: Pager
}): string => {
  const { blog, series } = o
  const l = links(blog)
  const list = `<ol class="posts">${o.posts.map((p) =>
    `<li><a class="post-link" href="${escapeHtml(l.post(p.slug))}">${escapeHtml(p.title)}</a><time datetime="${escapeHtml(p.publishedAt)}">${formatDate(p.publishedAt)}</time>${p.excerpt ? `<p>${escapeHtml(p.excerpt)}</p>` : ""}</li>`
  ).join("\n")}</ol>${pagerHtml(o.pager)}`
  return page({
    themeId: o.themeId,
    blog,
    title: `${series.title} · ${blog.title}`,
    description: series.description,
    canonical: o.pager && o.pager.page > 1 ? `${l.series(series.slug)}/page/${o.pager.page}` : l.series(series.slug),
    ogType: "website",
    body: `<main class="index">\n<p class="series-note">A series on <a href="${escapeHtml(l.home)}">${escapeHtml(blog.title)}</a></p>\n<h1>${escapeHtml(series.title)}</h1>${series.description ? `<p class="lede">${escapeHtml(series.description)}</p>` : ""}\n${list}\n</main>`
  })
}

export const renderNotFoundPage = (o: { themeId: ThemeId; blog: BlogInfo }): string =>
  page({
    themeId: o.themeId,
    blog: o.blog,
    title: `Not found · ${o.blog.title}`,
    description: "",
    body: `<main class="index"><h1>Not found</h1><p class="empty">This page doesn't exist, or it was taken down. <a href="${escapeHtml(links(o.blog).home)}">See all posts</a>.</p></main>`
  })

/** A short answer on the blog itself, such as after signing up to its list. */
export const renderNoticePage = (o: { themeId: ThemeId; blog: BlogInfo; heading: string; text: string }): string =>
  page({
    themeId: o.themeId,
    blog: o.blog,
    title: `${o.heading} · ${o.blog.title}`,
    description: "",
    body: `<main class="index"><h1>${escapeHtml(o.heading)}</h1><p class="empty">${escapeHtml(o.text)} <a href="${escapeHtml(links(o.blog).home)}">See all posts</a>.</p></main>`
  })

/** XML 1.0 can't carry most control characters or unpaired surrogates; one in a feed makes readers reject all of it. */
const xml = (s: string) =>
  escapeHtml(s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, ""))

/** A post longer than this (as HTML) goes into the feed as its excerpt and a link only, so one huge post can't make every feed fetch huge. */
export const MAX_FEED_ITEM_CHARS = 250_000

/** RSS 2.0 with the full post in content:encoded. Entries newest first. */
export const renderFeed = (o: { blog: BlogInfo; posts: ReadonlyArray<PostInfo & { readonly postId: string }>; updatedAt?: string; images?: ImageSource }): string => {
  const { blog } = o
  const l = links(blog)
  const items = o.posts.map((p) => {
    const url = l.post(p.slug)
    return `<item>
<title>${xml(p.title)}</title>
<link>${xml(url)}</link>
<guid isPermaLink="false">pocketpress:post:${xml(p.postId)}</guid>
<pubDate>${new Date(p.publishedAt).toUTCString()}</pubDate>
${p.tags.map((t) => `<category>${xml(t)}</category>`).join("")}
<description>${xml(excerpt(p.blocks, 280))}</description>
${(() => { const html = blocksHtml(p.blocks, o.images); return html.length > MAX_FEED_ITEM_CHARS ? "" : `<content:encoded>${xml(html)}</content:encoded>` })()}
</item>`
  })
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:atom="http://www.w3.org/2005/Atom">
<channel>
<title>${xml(blog.title)}</title>
<link>${xml(l.home)}</link>
<description>${xml(blog.description || blog.title)}</description>
<atom:link href="${xml(l.feed)}" rel="self" type="application/rss+xml"/>
${o.updatedAt ? `<lastBuildDate>${new Date(o.updatedAt).toUTCString()}</lastBuildDate>\n` : ""}${items.join("\n")}
</channel>
</rss>
`
}
