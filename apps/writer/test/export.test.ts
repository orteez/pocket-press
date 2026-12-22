import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readableAccent, themeCss } from "@pocketpress/renderer"
import type { Block, BlockType, TextRun } from "@pocketpress/schema"
import { describe, expect, it } from "vitest"
import { exportFiles, fileStem } from "../src/export/archive.ts"
import { markdownOf } from "../src/export/markdown.ts"
import { crc32, zip } from "../src/export/zip.ts"
import { neverSynced, type PostRecord } from "../src/local/store.ts"

const t = "2026-01-01T00:00:00.000Z"
let ids = 0
const block = (type: BlockType, content: Array<TextRun> | string, attrs?: Record<string, unknown>): Block => ({
  id: `b${++ids}`, type, rev: 0, activeId: "v", ...(attrs ? { attrs } : {}),
  variants: [{ id: "v", source: "human", createdAt: t, content: typeof content === "string" ? [{ text: content }] : content }]
})
const post = (postId: string, title: string, blocks: Array<Block> = [block("paragraph", "Words.")], extra: Partial<PostRecord> = {}): PostRecord =>
  ({ postId, title, blocks, updatedAt: t, synced: neverSynced, ...extra })
const body = (...blocks: Array<Block>) => markdownOf({ title: "T", tags: [], blocks }).replace("# T\n\n", "").trimEnd()

describe("a post as Markdown", () => {
  it("keeps bold, italic, code and links", () => {
    expect(body(block("paragraph", [
      { text: "a " }, { text: "bold", marks: [{ type: "bold" }] }, { text: " and " }, { text: "leaning", marks: [{ type: "italic" }] },
      { text: " run of " }, { text: "x = `1`", marks: [{ type: "code" }] }, { text: " from " },
      { text: "here", marks: [{ type: "link", href: "https://example.com/a(1) b" }] }, { text: "." }
    ]))).toBe("a **bold** and *leaning* run of `` x = `1` `` from [here](https://example.com/a%281%29%20b).")
  })

  it("nests marks that overlap, with the longer one outside", () => {
    expect(body(block("paragraph", [
      { text: "very ", marks: [{ type: "bold" }] }, { text: "much", marks: [{ type: "italic" }, { type: "bold" }] }, { text: " so", marks: [{ type: "bold" }] }
    ]))).toBe("**very *much* so**")
  })

  it("moves spaces out of a mark, and uses a tag where stars would not be read", () => {
    expect(body(block("paragraph", [{ text: "one" }, { text: " two ", marks: [{ type: "bold" }] }, { text: "three" }])))
      .toBe("one **two** three")
    expect(body(block("paragraph", [{ text: "see" }, { text: "(this)", marks: [{ type: "italic" }] }, { text: "now" }])))
      .toBe("see<em>(this)</em>now")
  })

  it("escapes text that would otherwise be read as Markdown", () => {
    expect(body(block("paragraph", "# not a heading"))).toBe("\\# not a heading")
    expect(body(block("paragraph", "1999. A year"))).toBe("1999\\. A year")
    expect(body(block("paragraph", "- and *stars* [x](y) <b> a_b _c_ &amp; `q`")))
      .toBe("\\- and \\*stars\\* \\[x\\](y) \\<b> a_b \\_c\\_ \\&amp; \\`q\\`")
    expect(body(block("paragraph", [{ text: "Look!" }, { text: "me", marks: [{ type: "link", href: "https://e.com" }] }])))
      .toBe("Look\\![me](https://e.com)")
    expect(body(block("heading", "Learning C #"))).toBe("## Learning C \\#")
  })

  it("drops a script link but keeps its words", () => {
    expect(body(block("paragraph", [{ text: "tap", marks: [{ type: "link", href: "javascript:alert(1)" }] }]))).toBe("tap")
  })

  it("keeps heading levels, line breaks and quotes", () => {
    expect(body(block("heading", "Two", { level: 2 }), block("heading", "Three", { level: 3 }), block("quote", "a\nb"), block("paragraph", "c\nd"), block("divider", "")))
      .toBe("## Two\n\n### Three\n\n> a\\\n> b\n\nc\\\nd\n\n---")
  })

  it("numbers ordered lists and keeps neighbouring lists apart", () => {
    const one = block("list", [{ text: "first\nsec" }, { text: "ond\nthird", marks: [{ type: "bold" }] }], { ordered: true })
    expect(body(one, block("list", "again", { ordered: true }), block("list", "x\ny"), block("list", "z")))
      .toBe("1. first\n2. sec**ond**\n3. **third**\n\n1) again\n\n- x\n- y\n\n* z")
  })

  it("writes only the version in use", () => {
    const b = block("paragraph", "old")
    const two: Block = { ...b, activeId: "w", variants: [...b.variants, { id: "w", source: "human", createdAt: t, content: [{ text: "new" }] }] }
    expect(body(two)).toBe("new")
  })
})

describe("the zip writer", () => {
  it("computes the standard checksum", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926)
  })

  it("writes an archive that another program reads back, non-ASCII names included", () => {
    const files = [{ name: "posts/café-日本-🎉.md", content: "héllo\n" }, { name: "posts/empty.md", content: "" }, { name: "manifest.json", content: "{}" }]
    const dir = mkdtempSync(join(tmpdir(), "pp-zip-"))
    try {
      const path = join(dir, "a.zip")
      writeFileSync(path, zip(files))
      const read = execFileSync("python3", ["-I", "-c",
        "import zipfile,json,sys; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(json.dumps([{'name':n,'content':z.read(n).decode()} for n in z.namelist()]))",
        path], { encoding: "utf8" })
      expect(JSON.parse(read)).toEqual(files)
    } finally {
      rmSync(dir, { recursive: true })
    }
  })

  it("refuses two files with one name", () => {
    expect(() => zip([{ name: "a", content: "1" }, { name: "a", content: "2" }])).toThrow("two files called a")
  })
})

describe("a full export", () => {
  const at = new Date("2026-02-03T04:05:06.000Z")
  const names = (records: Array<PostRecord>, look?: Parameters<typeof exportFiles>[1]) => exportFiles(records, look, at).map((f) => f.name)
  const read = (files: ReturnType<typeof exportFiles>, name: string) => files.find((f) => f.name === name)!.content

  it("names files from titles in any script", () => {
    expect([fileStem("Hello, World!"), fileStem("Café на 日本"), fileStem("!!!"), fileStem("CON"), fileStem("a".repeat(100)).length])
      .toEqual(["hello-world", "café-на-日本", "untitled", "con-post", 60])
  })

  it("gives posts with the same title their own files, and keeps a published post's address", () => {
    const look = { blog: null, posts: { p3: { slug: "same", themeId: null, publishedAt: t } } }
    expect(names([post("p1", "Same"), post("p2", "same!"), post("p3", "Renamed since")], look).filter((n) => n.endsWith(".md")))
      .toEqual(["posts/same-2.md", "posts/same-3.md", "posts/same.md"])
  })

  it("holds each post twice, the theme and a manifest, and leaves deleted posts out", () => {
    const look = {
      blog: { handle: "amy", title: "Slow <Notes>", description: "", themeId: "night" as const, url: "https://amy.example" },
      posts: { p2: { slug: "two", themeId: "plain" as const, publishedAt: "2026-01-05T00:00:00.000Z" } }
    }
    const files = exportFiles([post("p1", "One", undefined, { tags: ["tea"], archived: true }), post("p2", "Two"), post("p3", "Gone", undefined, { deleted: true })], look, at)
    expect(files.map((f) => f.name)).toEqual(["manifest.json", "posts/one.md", "posts/one.html", "posts/two.md", "posts/two.html", "theme/theme.css", "theme/tokens.json"])
    expect(read(files, "theme/theme.css")).toBe(themeCss("night"))
    expect(JSON.parse(read(files, "theme/tokens.json")).tokens.colors.bg).toBe("#15171c")
    expect(read(files, "posts/one.html")).toContain("Slow &lt;Notes&gt;")
    expect(read(files, "posts/one.html")).toContain(`<style>${themeCss("night")}</style>`)
    expect(read(files, "posts/two.html")).toContain(`<style>${themeCss("plain")}</style>`)
    expect(read(files, "posts/two.html")).toContain("5 January 2026")
    expect(JSON.parse(read(files, "manifest.json"))).toEqual({
      format: "pocketpress-export", version: 1, exportedAt: "2026-02-03T04:05:06.000Z", blog: look.blog,
      theme: { id: "night", css: "theme/theme.css", tokens: "theme/tokens.json" },
      posts: [
        { postId: "p1", title: "One", tags: ["tea"], archived: true, updatedAt: t, publishedAt: null, theme: "night", markdown: "posts/one.md", html: "posts/one.html" },
        { postId: "p2", title: "Two", tags: [], archived: false, updatedAt: t, publishedAt: "2026-01-05T00:00:00.000Z", theme: "plain", markdown: "posts/two.md", html: "posts/two.html" }
      ]
    })
  })

  it("carries the blog's accent colour into the theme and every post", () => {
    const tweaks = { accent: "#1d4ed8" }
    const look = { blog: { handle: "amy", title: "Notes", description: "", themeId: "night" as const, tweaks, url: "https://amy.example" }, posts: {} }
    const files = exportFiles([post("p1", "One")], look, at)
    const used = readableAccent("night", tweaks.accent)
    expect(read(files, "theme/theme.css")).toBe(themeCss("night", tweaks))
    expect(read(files, "posts/one.html")).toContain(`--c-accent:${used}`)
    expect(JSON.parse(read(files, "theme/tokens.json"))).toMatchObject({ tokens: { colors: { accent: used } }, tweaks })
  })

  it("still hands over a damaged post, as data", () => {
    const damaged = post("p1", "Broken", [{ id: "b", type: "paragraph" } as unknown as Block])
    const files = exportFiles([damaged], undefined, at)
    expect(files.map((f) => f.name)).toEqual(["manifest.json", "posts/broken.json", "theme/theme.css", "theme/tokens.json"])
    expect(JSON.parse(read(files, "posts/broken.json")).blocks).toEqual([{ id: "b", type: "paragraph" }])
  })
})

describe("an image block in an export", () => {
  const image = block("image", "My cat", { src: "https://example.com/a (cat).jpg", alt: "A [cat]" })

  it("keeps the picture, its description and its caption in Markdown", () => {
    expect(body(image)).toBe("![A \\[cat\\]](https://example.com/a%20%28cat%29.jpg)\n\nMy cat")
  })

  it("keeps only the caption when there is no address a page would show", () => {
    expect(body(block("image", "Caption", { imageId: "i1" }))).toBe("Caption")
    expect(body(block("image", "Caption", { src: "javascript:alert(1)" }))).toBe("Caption")
  })
})
