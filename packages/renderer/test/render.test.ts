import { DEFAULT_THEME, type ResolvedBlock } from "@pocketpress/schema"
import { describe, expect, it } from "vitest"
import {
  blockHtml, contrast, excerpt, readableAccent, renderExportPage, renderFeed, renderIndexPage, renderPostPage, renderSeriesPage, safeHref, THEME_LIST, themeCss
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
    const feed = renderFeed({ blog, posts: [{ ...post, postId: "p<1" }] })
    expect(feed).toMatch(/^<\?xml version="1.0"/)
    expect(feed).toContain("<title>Kettle &lt;first&gt;</title>")
    expect(feed).toContain("<link>https://amy.example.blog/kettle-first</link>")
    expect(feed).toContain("<guid isPermaLink=\"false\">pocketpress:post:p&lt;1</guid>")
    expect(feed).toContain("<category>tea</category>")
    expect(feed).toContain("&lt;strong&gt;Bold&lt;/strong&gt;")
    expect(feed).toContain("<pubDate>Tue, 01 Dec 2026 09:00:00 GMT</pubDate>")
  })

  it("keeps a feed id when the post's slug and the blog's address change", () => {
    const guid = (url: string, slug: string) => /<guid.*<\/guid>/.exec(renderFeed({ blog: { ...blog, url }, posts: [{ ...post, slug, postId: "p1" }] }))![0]
    expect(guid("https://amy.example.blog", "kettle-first")).toBe(`<guid isPermaLink="false">pocketpress:post:p1</guid>`)
    expect(guid("https://amy.com", "kettle-second")).toBe(`<guid isPermaLink="false">pocketpress:post:p1</guid>`)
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

describe("series", () => {
  const blog = { title: "Slow Notes", description: "", url: "https://amy.example" }
  const post = { title: "Second cup", slug: "second-cup", tags: [], blocks: [], publishedAt: "2026-01-02T00:00:00.000Z" }
  it("puts a note above the post and previous/next links below, escaped", () => {
    const html = renderPostPage({
      themeId: DEFAULT_THEME, blog, post,
      series: { title: "A <b>series</b>", slug: "a-series", number: 2, total: 3, previous: { title: "One", slug: "one" }, next: { title: "Three & more", slug: "three" } }
    })
    expect(html).toContain(`Part 2 of 3 in <a href="https://amy.example/series/a-series">A &lt;b&gt;series&lt;/b&gt;</a>`)
    expect(html).toContain(`<a class="prev" href="https://amy.example/one"><small>Previous</small>One</a>`)
    expect(html).toContain(`<small>Next</small>Three &amp; more</a>`)
  })
  it("adds nothing for a post outside a series, or a series of one", () => {
    expect(renderPostPage({ themeId: DEFAULT_THEME, blog, post })).not.toContain(`<p class="series-note">`)
    const html = renderPostPage({ themeId: DEFAULT_THEME, blog, post, series: { title: "S", slug: "s", number: 1, total: 1 } })
    expect(html).toContain("Part 1 of 1")
    expect(html).not.toContain(`<nav class="series-nav"`)
  })
  it("renders a series page with its posts in the order given", () => {
    const entry = (title: string, slug: string) => ({ title, slug, excerpt: "", publishedAt: "2026-01-01T00:00:00.000Z" })
    const html = renderSeriesPage({ themeId: DEFAULT_THEME, blog, series: { title: "S", slug: "s", description: "About it" }, posts: [entry("A", "a"), entry("B", "b")] })
    expect(html).toContain("<h1>S</h1>")
    expect(html.indexOf(">A<")).toBeLessThan(html.indexOf(">B<"))
    expect(html).toContain(`<link rel="canonical" href="https://amy.example/series/s">`)
  })
  it("lists series on the home page only when there are some", () => {
    const home = (series?: Array<{ title: string; slug: string; description: string; postCount: number }>) =>
      renderIndexPage({ themeId: DEFAULT_THEME, blog, posts: [], ...(series ? { series } : {}) })
    expect(home()).not.toContain(`<ul class="series-list">`)
    expect(home([{ title: "S", slug: "s", description: "", postCount: 1 }])).toContain("1 part</span>")
  })
})

describe("hardening", () => {
  it("keeps the feed valid XML when text holds control characters or lone surrogates", () => {
    const xml = renderFeed({ blog, posts: [{ ...post, postId: "p1", title: "A\u0008B\ud800C", blocks: [p("x", "x\u0000y\u000bz")] }] })
    // eslint-disable-next-line no-control-regex
    expect(xml).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff]/)
    expect(xml).toContain("<title>ABC</title>")
  })

  it("never cuts an excerpt in the middle of a character", () => {
    const text = `${"a".repeat(179)}😀 tail`
    expect(excerpt([p("x", text)], 180)).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/)
  })

  it("refuses backslash paths that browsers read as another host", () => {
    expect(safeHref("/\\evil.test")).toBeNull()
    expect(safeHref("/ok/path")).toBe("/ok/path")
  })

  it("exposes Open Graph tags on posts and the home page", () => {
    const html = renderPostPage({ themeId: "paper", blog, post })
    expect(html).toContain(`<meta property="og:title" content="Kettle &lt;first&gt;">`)
    expect(html).toContain(`<meta property="og:type" content="article">`)
    expect(html).toContain(`<meta property="og:url" content="https://amy.example.blog/kettle-first">`)
    const home = renderIndexPage({ themeId: "paper", blog, posts: [] })
    expect(home).toContain(`<meta property="og:type" content="website">`)
  })
})

describe("uploaded pictures", () => {
  const image = (attrs: Record<string, unknown>, caption = "Boats"): ResolvedBlock => ({ id: "i", type: "image", attrs, content: caption ? [{ text: caption }] : [] })
  const id = "img_abcdefghij0123456789"

  it("are addressed from their id, with their size written so nothing moves", () => {
    expect(blockHtml(image({ imageId: id, width: 800, height: 600, alt: "A \"boat\"" }), "https://img.example.com"))
      .toBe(`<figure><img src="https://img.example.com/${id}" alt="A &quot;boat&quot;" width="800" height="600" loading="lazy"><figcaption>Boats</figcaption></figure>`)
    expect(blockHtml(image({ imageId: id, width: 1500, height: 2000 }, ""), "https://img.example.com"))
      .toContain(`srcset="https://img.example.com/${id}-s 750w, https://img.example.com/${id} 1500w"`)
  })

  it("keep the caption when there's nowhere to load them from, and ignore ids that aren't ids", () => {
    expect(blockHtml(image({ imageId: id }))).toBe("<figure><figcaption>Boats</figcaption></figure>")
    expect(blockHtml(image({ imageId: "../../etc/passwd" }), "https://img.example.com")).toBe("")
  })
})

describe("accent colour", () => {
  const styleOf = (html: string) => /<style>(.*?)<\/style>/s.exec(html)![1]!
  
  it("is used as chosen on a theme it can be read on, and shaded where it can't", () => {
    expect(readableAccent("plain", "#1D4ED8")).toBe("#1d4ed8")
    for (const theme of THEME_LIST) {
      for (const colour of ["#ffffff", "#000000", "#ffff00", "#1d4ed8", "#808080"]) {
        const used = readableAccent(theme.id, colour)
        expect(contrast(used, theme.tokens.colors.bg!), `${colour} on ${theme.id}`).toBeGreaterThanOrEqual(4.5)
      }
    }
    // Lighter on the dark theme, darker on a light one.
    expect(contrast(readableAccent("night", "#1d4ed8"), "#ffffff")).toBeLessThan(contrast("#1d4ed8", "#ffffff"))
    expect(contrast(readableAccent("paper", "#ffff00"), "#000000")).toBeLessThan(contrast("#ffff00", "#000000"))
  })

  it("goes into every kind of page, the same as into its stylesheet", () => {
    const tweaked = { ...blog, tweaks: { accent: "#15803d" } }
    const css = themeCss("paper", tweaked.tweaks)
    expect(css).toContain("--c-accent:#15803d")
    expect(styleOf(renderPostPage({ themeId: "paper", blog: tweaked, post }))).toBe(css)
    expect(styleOf(renderIndexPage({ themeId: "paper", blog: tweaked, posts: [] }))).toBe(css)
    expect(styleOf(renderExportPage({ themeId: "paper", tweaks: tweaked.tweaks, post }))).toBe(css)
  })

  it("leaves a theme's stylesheet alone without one, and ignores anything that isn't a plain colour", () => {
    expect(themeCss("paper", {})).toBe(themeCss("paper"))
    for (const accent of ["red", "#fff", "#c2410c;}body{display:none", "#000000</style><script>", "url(https://x.test)"]) {
      expect(themeCss("paper", { accent }), accent).toBe(themeCss("paper"))
    }
  })

  it("keeps dark themes dark and light ones light", () => {
    expect(themeCss("night", { accent: "#ffffff" })).toContain("color-scheme:dark")
    expect(themeCss("paper")).toContain("color-scheme:light")
    expect(themeCss("plain")).toContain("color-scheme:light")
  })
})
