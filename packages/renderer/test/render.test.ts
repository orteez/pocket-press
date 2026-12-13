import { DEFAULT_THEME, type ResolvedBlock } from "@pocketpress/schema"
import { describe, expect, it } from "vitest"
import {
  blockHtml, excerpt, renderFeed, renderIndexPage, renderPostPage, safeHref, THEME_LIST, themeCss
} from "../src/index.ts"

const p = (id: string, text: string, extra: Partial<ResolvedBlock> = {}): ResolvedBlock => ({ id, type: "paragraph", content: [{ text }], ...extra })
const blog = { title: "Slow Notes", description: "Mornings & other things", url: "https://amy.example.blog" }
const post = {
  title: "Kettle <first>", slug: "kettle-first", tags: ["slow mornings", "tea"], publishedAt: "2026-12-01T09:00:00.000Z",
  blocks: [
    { id: "h", type: "heading", attrs: { level: 2 }, content: [{ text: "Why" }] },
    { id: "a", type: "paragraph", content: [{ text: "Bold", marks: [{ type: "bold" }] }, { text: " and " }, { text: "link", marks: [{ type: "link", href: "https://x.test/?a=1&b=2" }] }] },
    { id: "q", type: "quote", content: [{ text: "Wait for the kettle." }] },
    { id: "d", type: "divider", content: [] }
  ] satisfies Array<ResolvedBlock>
}

describe("blocks", () => {
  it("escapes text and attributes", () => {
    expect(blockHtml(p("x", `<script>alert("x")</script>`))).toBe("<p>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;</p>")
  })

  it("renders marks, nesting them in order", () => {
    expect(blockHtml({ id: "x", type: "paragraph", content: [{ text: "hi", marks: [{ type: "bold" }, { type: "italic" }] }] }))
      .toBe("<p><em><strong>hi</strong></em></p>")
  })

  it("drops links that aren't web or mail links", () => {
    expect(safeHref("javascript:alert(1)")).toBeNull()
    expect(safeHref("data:text/html,hi")).toBeNull()
    expect(safeHref("//evil.test")).toBeNull()
    expect(safeHref("example.com")).toBe("https://example.com")
    expect(blockHtml({ id: "x", type: "paragraph", content: [{ text: "click", marks: [{ type: "link", href: "javascript:alert(1)" }] }] }))
      .toBe("<p>click</p>")
  })

  it("skips empty paragraphs and renders dividers", () => {
    expect(blockHtml(p("x", ""))).toBe("")
    expect(blockHtml({ id: "d", type: "divider", content: [] })).toBe("<hr>")
  })

  it("takes an excerpt from the text, not headings", () => {
    expect(excerpt(post.blocks)).toBe("Bold and link Wait for the kettle.")
    expect(excerpt([p("a", "word ".repeat(100))], 40)).toMatch(/^(word ){6,}word…$/)
  })
})

describe("pages", () => {
  it("renders a post page with title, date, tags, and no scripts", () => {
    const html = renderPostPage({ themeId: DEFAULT_THEME, blog, post })
    expect(html).toContain("<h1>Kettle &lt;first&gt;</h1>")
    expect(html).toContain(`<time datetime="2026-12-01T09:00:00.000Z">1 December 2026</time>`)
    expect(html).toContain(`href="https://x.test/?a=1&amp;b=2"`)
    expect(html).toContain(`href="https://amy.example.blog/tags/slow-mornings">#slow mornings</a>`)
    expect(html).toContain(`<link rel="canonical" href="https://amy.example.blog/kettle-first">`)
    expect(html).not.toMatch(/<script/i)
    expect(html).toContain(`<style>${themeCss(DEFAULT_THEME)}</style>`)
  })

  it("keeps a post page under 30 KB in every theme", () => {
    const long = { ...post, blocks: Array.from({ length: 40 }, (_, i) => p(`b${i}`, "A sentence of ordinary length for a blog post. ".repeat(4))) }
    for (const t of THEME_LIST) expect(new TextEncoder().encode(renderPostPage({ themeId: t.id, blog, post: long })).length).toBeLessThan(30_000)
  })

  it("lists posts on the index, or says there are none", () => {
    const html = renderIndexPage({ themeId: "plain", blog, posts: [{ title: "One", slug: "one", excerpt: "First", publishedAt: post.publishedAt }] })
    expect(html).toContain(`<a class="post-link" href="https://amy.example.blog/one">One</a>`)
    expect(html).toContain(`<p class="lede">Mornings &amp; other things</p>`)
    expect(renderIndexPage({ themeId: "night", blog, posts: [], tag: "tea" })).toContain("No posts with this tag.")
  })

  it("builds a valid-looking RSS feed with full content", () => {
    const feed = renderFeed({ blog, posts: [post] })
    expect(feed).toMatch(/^<\?xml version="1.0"/)
    expect(feed).toContain("<title>Kettle &lt;first&gt;</title>")
    expect(feed).toContain("<guid isPermaLink=\"true\">https://amy.example.blog/kettle-first</guid>")
    expect(feed).toContain("<category>tea</category>")
    expect(feed).toContain("&lt;strong&gt;Bold&lt;/strong&gt;")
    expect(feed).toContain("<pubDate>Tue, 01 Dec 2026 09:00:00 GMT</pubDate>")
  })

  it("keeps theme tokens from breaking out of the stylesheet", () => {
    for (const t of THEME_LIST) expect(themeCss(t.id)).not.toMatch(/<\/style/i)
  })
})

describe("lists", () => {
  const list = (content: Array<{ text: string; marks?: Array<{ type: "bold" }> }>, ordered = false): ResolvedBlock => ({
    id: "l", type: "list", ...(ordered ? { attrs: { ordered: true } } : {}), content
  })
  it("makes one item per line, ordered or not", () => {
    expect(blockHtml(list([{ text: "milk\neggs" }]))).toBe("<ul><li>milk</li><li>eggs</li></ul>")
    expect(blockHtml(list([{ text: "one\ntwo" }], true))).toBe("<ol><li>one</li><li>two</li></ol>")
  })
  it("keeps tags balanced when a mark spans two items, and skips empty lines", () => {
    expect(blockHtml(list([{ text: "a\n\nb", marks: [{ type: "bold" }] }]))).toBe("<ul><li><strong>a</strong></li><li><strong>b</strong></li></ul>")
  })
  it("renders nothing for an empty list", () => {
    expect(blockHtml(list([{ text: "\n" }]))).toBe("")
  })
})
