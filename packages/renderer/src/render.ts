import { tagSlug, type ResolvedBlock, type TextRun, type ThemeId } from "@pocketpress/schema"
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

export const blockHtml = (b: ResolvedBlock): string => {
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
    case "image": {
      const src = typeof attr(b, "src") === "string" ? safeHref(attr(b, "src") as string) : null
      if (!src || !/^https?:|^\//.test(src)) return ""
      const alt = typeof attr(b, "alt") === "string" ? (attr(b, "alt") as string) : ""
      return `<figure><img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" loading="lazy">${inner ? `<figcaption>${inner}</figcaption>` : ""}</figure>`
    }
    default:
      return inner ? `<p>${inner.replace(/\n/g, "<br>")}</p>` : ""
  }
}

export const blocksHtml = (blocks: ReadonlyArray<ResolvedBlock>): string => blocks.map(blockHtml).join("\n")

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
  const cut = text.slice(0, max)
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max - 20)).trimEnd()}…`
}

/** "12 December 2026". Always UTC, so the server and every reader see the same date. */
export const formatDate = (iso: string): string =>
  new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })

export interface BlogInfo {
  readonly title: string
  readonly description: string
  /** Absolute URL of the blog's home page, without a trailing slash. */
  readonly url: string
  /** Show the small "Made with PocketPress" line (free tier). */
  readonly branding?: boolean
}

export interface PostInfo {
  readonly title: string
  readonly slug: string
  readonly tags: ReadonlyArray<string>
  readonly blocks: ReadonlyArray<ResolvedBlock>
  readonly publishedAt: string
  readonly updatedAt?: string
}

export const links = (blog: Pick<BlogInfo, "url">) => ({
  home: `${blog.url}/`,
  post: (slug: string) => `${blog.url}/${encodeURIComponent(slug)}`,
  tag: (tag: string) => `${blog.url}/tags/${encodeURIComponent(tagSlug(tag))}`,
  feed: `${blog.url}/feed.xml`
})

const page = (o: {
  themeId: ThemeId
  blog: BlogInfo
  title: string
  description: string
  canonical?: string
  body: string
}): string => {
  const l = links(o.blog)
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(o.title)}</title>
${o.description ? `<meta name="description" content="${escapeHtml(o.description)}">\n` : ""}${o.canonical ? `<link rel="canonical" href="${escapeHtml(o.canonical)}">\n` : ""}<link rel="alternate" type="application/rss+xml" title="${escapeHtml(o.blog.title)}" href="${escapeHtml(l.feed)}">
<style>${themeCss(o.themeId)}</style>
</head>
<body>
<div class="wrap">
<header class="site"><a class="site-title" href="${escapeHtml(l.home)}">${escapeHtml(o.blog.title)}</a><a class="site-feed" href="${escapeHtml(l.feed)}">RSS</a></header>
${o.body}
<footer class="foot">© ${escapeHtml(o.blog.title)}${o.blog.branding === false ? "" : ` · Made with PocketPress`}</footer>
</div>
</body>
</html>
`
}

const tagList = (blog: BlogInfo, tags: ReadonlyArray<string>) =>
  tags.length === 0
    ? ""
    : `<ul class="tags">${tags.map((t) => `<li><a href="${escapeHtml(links(blog).tag(t))}">#${escapeHtml(t)}</a></li>`).join("")}</ul>`

export const renderPostPage = (o: { themeId: ThemeId; blog: BlogInfo; post: PostInfo }): string => {
  const { blog, post } = o
  const url = links(blog).post(post.slug)
  const updated = post.updatedAt && formatDate(post.updatedAt) !== formatDate(post.publishedAt)
    ? ` · updated <time datetime="${escapeHtml(post.updatedAt)}">${formatDate(post.updatedAt)}</time>`
    : ""
  return page({
    themeId: o.themeId,
    blog,
    title: `${post.title} · ${blog.title}`,
    description: excerpt(post.blocks, 160),
    canonical: url,
    body: `<main>
<article>
<h1>${escapeHtml(post.title)}</h1>
<p class="meta"><time datetime="${escapeHtml(post.publishedAt)}">${formatDate(post.publishedAt)}</time>${updated}</p>
${blocksHtml(post.blocks)}
${tagList(blog, post.tags)}
</article>
</main>`
  })
}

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
    ).join("\n")}</ul>`
  return page({
    themeId: o.themeId,
    blog,
    title: o.tag === undefined ? blog.title : `#${o.tag} · ${blog.title}`,
    description: o.tag === undefined ? blog.description : "",
    canonical: o.tag === undefined ? l.home : l.tag(o.tag),
    body: `<main class="index">\n${heading}\n${list}\n</main>`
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

const xml = (s: string) => escapeHtml(s)

/** RSS 2.0 with the full post in content:encoded. Entries newest first. */
export const renderFeed = (o: { blog: BlogInfo; posts: ReadonlyArray<PostInfo>; updatedAt?: string }): string => {
  const { blog } = o
  const l = links(blog)
  const items = o.posts.map((p) => {
    const url = l.post(p.slug)
    return `<item>
<title>${xml(p.title)}</title>
<link>${xml(url)}</link>
<guid isPermaLink="true">${xml(url)}</guid>
<pubDate>${new Date(p.publishedAt).toUTCString()}</pubDate>
${p.tags.map((t) => `<category>${xml(t)}</category>`).join("")}
<description>${xml(excerpt(p.blocks, 280))}</description>
<content:encoded>${xml(blocksHtml(p.blocks))}</content:encoded>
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
