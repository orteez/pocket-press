import "fake-indexeddb/auto"
import { deflateRawSync } from "node:zlib"
import { MAX_BLOCK_BYTES, MAX_BLOCK_CHARS, plainText, resolveBlock, SyncRequest, type Block, type BlockType, type Mark, type TextRun } from "@pocketpress/schema"
import { Schema } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import { exportFiles } from "../src/export/archive.ts"
import { markdownOf } from "../src/export/markdown.ts"
import { crc32, zip } from "../src/export/zip.ts"
import { importFiles, MAX_FILE_BYTES } from "../src/import/files.ts"
import { parsePost } from "../src/import/markdown.ts"
import { postProblem } from "../src/local/resilience.ts"
import { hasUnsyncedChanges, LocalStore, neverSynced, type PostRecord } from "../src/local/store.ts"

const t = "2026-01-01T00:00:00.000Z"
let ids = 0
const block = (type: BlockType, content: Array<TextRun> | string, attrs?: Record<string, unknown>): Block => ({
  id: `b${++ids}`, type, rev: 0, activeId: "v", ...(attrs ? { attrs } : {}),
  variants: [{ id: "v", source: "human", createdAt: t, content: typeof content === "string" ? (content ? [{ text: content }] : []) : content }]
})
const post = (postId: string, title: string, blocks: Array<Block>, extra: Partial<PostRecord> = {}): PostRecord =>
  ({ postId, title, blocks, updatedAt: t, synced: neverSynced, ...extra })

const parse = (body: string, name = "file") => parsePost(body, name)
/** A post's blocks as [type, runs, attrs?], without ids. */
const shape = (blocks: ReadonlyArray<Block>) => blocks.map(resolveBlock).map((b) => [b.type, b.content, ...(b.attrs ? [b.attrs] : [])])
const texts = (blocks: ReadonlyArray<Block>) => blocks.map((b) => plainText(resolveBlock(b).content))
const p = (...content: Array<TextRun>) => ["paragraph", content]
const bold: Mark = { type: "bold" }
const italic: Mark = { type: "italic" }
const code: Mark = { type: "code" }
const link = (href: string): Mark => ({ type: "link", href })

const stores: Array<LocalStore> = []
const open = async () => {
  const store = await LocalStore.open(`import${++ids}`)
  stores.push(store)
  return store
}
afterEach(() => { for (const s of stores.splice(0)) s.close() })
const file = (name: string, content: BlobPart, lastModified = 0) => new File([content], name, { lastModified })
const titles = async (store: LocalStore) => (await store.list()).map((e) => e.title)

describe("Markdown as blocks", () => {
  it("reads headings, paragraphs, quotes, lists and dividers", () => {
    const r = parse("# Title\n\nOne\ntwo  \nthree\\\nfour\n\n## Two\n\n#### Four ##\n\nSetext\n---\n\n> a\n> b\n>\n> c\n\n- x\n- y\n  z\n\n1. n\n2. m\n\n***\n")
    expect(r.title).toBe("Title")
    expect(shape(r.blocks)).toEqual([
      p({ text: "One two\nthree\nfour" }),
      ["heading", [{ text: "Two" }], { level: 2 }], ["heading", [{ text: "Four" }], { level: 3 }], ["heading", [{ text: "Setext" }], { level: 2 }],
      ["quote", [{ text: "a b" }]], ["quote", [{ text: "c" }]],
      ["list", [{ text: "x\ny z" }]], ["list", [{ text: "n\nm" }], { ordered: true }],
      ["divider", []]
    ])
    expect(r.notes).toEqual([])
    expect(r.blocks.flatMap((b) => b.variants.map((v) => v.source))).toEqual(Array(9).fill("human"))
  })

  it("reads bold, italic, code and links, by CommonMark's rules", () => {
    const runs = (s: string) => resolveBlock(parse(s).blocks[0]!).content
    expect(runs("a **b *c*** `d ``e` [f **g**](https://h.example/i_(j) \"k\") <https://l.example> &amp; &#x1F600;")).toEqual([
      { text: "a " }, { text: "b ", marks: [bold] }, { text: "c", marks: [bold, italic] }, { text: " " }, { text: "d ``e", marks: [code] }, { text: " " },
      { text: "f ", marks: [link("https://h.example/i_(j)")] }, { text: "g", marks: [link("https://h.example/i_(j)"), bold] }, { text: " " },
      { text: "https://l.example", marks: [link("https://l.example")] }, { text: " & 😀" }
    ])
    expect(runs("snake_case_name 2 * 3 * 4 \\*no\\* **open _x")).toEqual([{ text: "snake_case_name 2 * 3 * 4 *no* **open _x" }])
    expect(runs("[One] and [two][ONE]\n\n[one]: <https://a.example> 'T'")).toEqual([
      { text: "One", marks: [link("https://a.example")] }, { text: " and " }, { text: "two", marks: [link("https://a.example")] }
    ])
    expect(runs("<strong>a</strong><em>b</em> <a href=\"https://c.example/?a=1&amp;b=2\">c</a>")).toEqual([
      { text: "a", marks: [bold] }, { text: "b", marks: [italic] }, { text: " " }, { text: "c", marks: [link("https://c.example/?a=1&b=2")] }
    ])
  })

  it("keeps what a post can't hold as the text it was, and says so", () => {
    const kept: Array<[string, string]> = [
      ["| a | b |\n|---|---|\n| 1 | 2 |", "tables"],
      ["```js\nlet x = **1**\n\n  y\n```", "code blocks"],
      ["    indented\n    code", "code blocks"],
      ["<div class=\"x\">\n<b>hi</b>\n</div>", "HTML"],
      ["<!-- a\n\nb -->", "HTML"],
      ["<script>\n\nalert(1)\n</script>", "HTML"],
      ["[^1]: A **note**.", "footnotes"],
      ["- a\n  - b\n- c", "nested or unusual lists"],
      ["3. c\n4. d", "nested or unusual lists"]
    ]
    for (const [source, why] of kept) {
      const r = parse(`Before.\n\n${source}\n\nAfter.`)
      expect(texts(r.blocks)).toEqual(["Before.", source, "After."])
      expect(r.notes).toEqual([`Kept as plain text: ${why}.`])
    }
    const mixed = parse("See ![cat](https://c.example/a.png) and[^1] <span>x</span> ~~old~~")
    expect(texts(mixed.blocks)).toEqual(["See ![cat](https://c.example/a.png) and[^1] <span>x</span> ~~old~~"])
    expect(mixed.notes).toEqual(["Kept as plain text: pictures inside text, footnotes, HTML, crossed-out words."])
    const quote = parse("> a\n> - b")
    expect(shape(quote.blocks)).toEqual([["quote", [{ text: "a\n- b" }]]])
    expect(quote.notes).toEqual(["Kept as plain text: quotes with more than text in them."])
    expect(texts(parse("[x]: https://unused.example").blocks)).toEqual(["[x]: https://unused.example"])
  })

  it("keeps a picture on its own as an image at its old address", () => {
    const r = parse("![A \\[cat\\]](https://e.example/a%20cat.jpg \"Tom\")\n![](https://e.example/b.jpg)\n\n![local](img/c.jpg)")
    expect(shape(r.blocks)).toEqual([
      ["image", [{ text: "Tom" }], { src: "https://e.example/a%20cat.jpg", alt: "A [cat]" }],
      ["image", [], { src: "https://e.example/b.jpg" }],
      p({ text: "![local](img/c.jpg)" })
    ])
    expect(r.notes).toEqual(["Kept as plain text: pictures inside text.", "Its pictures still load from their old address."])
  })

  it("never makes a link that could run something, and loses neither its words nor its address", () => {
    for (const href of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,x", "vbscript:x", "//evil.example", "post.md", "java&#115;cript:alert(1)"]) {
      const r = parse(`[tap](${href})\n\n<${href}>\n\n<a href="${href}">tap</a>\n\n![x](${href})\n\n[y][r]\n\n[r]: ${href}`)
      expect(r.blocks.every((b) => b.type === "paragraph")).toBe(true)
      expect(r.blocks.flatMap((b) => resolveBlock(b).content).flatMap((x) => x.marks ?? [])).toEqual([])
      expect(texts(r.blocks)[0]).toContain("[tap](")
      expect(texts(r.blocks).at(-1)).toMatch(/^\[y\]\[r\] \(.+\)$/)
    }
    expect(parse("[a](/old/post)").notes).toEqual(["Links that pointed inside the old site: /old/post."])
  })
})

describe("the top of a file", () => {
  it("takes title, tags and date from front matter, and reports the rest", () => {
    const r = parse("---\ntitle: \"Hello: a \\\"start\\\"\"\ndate: 2020-02-03\ntags: [Tea, 'Slow Mornings']\nslug: hello\ndescription: Words\n---\n# Hello: a \"start\"\n\nBody")
    expect([r.title, r.tags, r.date, texts(r.blocks)]).toEqual(["Hello: a \"start\"", ["tea", "slow mornings"], Date.parse("2020-02-03"), ["Body"]])
    expect(r.notes).toEqual(["Left out from the top of the file: slug, description."])
    expect(parse("---\ntitle: >\n  Two\n  lines\ntags:\n  - a\n  - b\n---\nx")).toMatchObject({ title: "Two lines", tags: ["a", "b"] })
    expect(parse("+++\ntitle = \"T\"\ntags = [\"a\", \"b\"]\n+++\nx")).toMatchObject({ title: "T", tags: ["a", "b"] })
  })

  it("leaves a divider and text alone when they only look like front matter", () => {
    expect(shape(parse("---\n\nJust words here.\n\n---\n\nMore").blocks)).toEqual([["divider", []], p({ text: "Just words here." }), ["divider", []], p({ text: "More" })])
  })

  it("falls back to the first heading, then the file's name, and never loses a heading", () => {
    expect(parse("Intro\n\n# Later\n\nx")).toMatchObject({ title: "Later" })
    expect(texts(parse("Intro\n\n# Later\n\nx").blocks)).toEqual(["Intro", "Later", "x"])
    expect(texts(parse("---\ntitle: A\n---\n# B\n\nx").blocks)).toEqual(["B", "x"])
    expect(texts(parse("# [A](https://a.example)\n\nx").blocks)).toEqual(["A", "x"])
    expect(parse("words", "my post").title).toBe("my post")
  })

  it("shortens a long title but keeps all of it, and names tags that don't fit", () => {
    const long = "word ".repeat(100).trim()
    const r = parse(`# ${long}\n\nx`)
    expect(r.title.length).toBeLessThanOrEqual(300)
    expect(texts(r.blocks)).toEqual([long, "x"])
    const tags = parse(`---\ntags: [${Array.from({ length: 12 }, (_, i) => `t${i}`).join(", ")}]\n---\nx`)
    expect(tags.tags).toHaveLength(10)
    expect(tags.notes).toEqual(["Tags that didn't fit: t10, t11."])
  })

  it("takes a line of hashtags under the title as tags, but not a sentence", () => {
    expect(parse("# T\n\n#tea #slow\n\nx")).toMatchObject({ tags: ["tea", "slow"] })
    expect(texts(parse("# T\n\n#1 reason to go\n\nx").blocks)).toEqual(["#1 reason to go", "x"])
  })
})

/** What the export tests write, and more: every block type and every awkward text. */
const awkward: Array<Block> = [
  block("paragraph", [{ text: "a " }, { text: "bold", marks: [bold] }, { text: " and " }, { text: "leaning", marks: [italic] }, { text: " x " }, { text: "x = `1`", marks: [code] }, { text: " from " }, { text: "here", marks: [link("https://example.com/a(1) b")] }, { text: "." }]),
  block("paragraph", [{ text: "very ", marks: [bold] }, { text: "much", marks: [italic, bold] }, { text: " so", marks: [bold] }]),
  block("paragraph", [{ text: "see" }, { text: "(this)", marks: [italic] }, { text: "now" }]),
  ...["# not a heading", "1999. A year", "- and *stars* [x](y) <b> a_b _c_ &amp; `q`", "a\n\nb", "| a | b |\n|---|---|", "---", "+++", "[^1]: note", "[x]: https://a.example", "    code", "~~~\nx", "\\", "title: x", "> q", "=== \n==="].map((s) => block("paragraph", s)),
  block("paragraph", [{ text: "Look!" }, { text: "me", marks: [link("https://e.com")] }]),
  block("heading", "Learning C #", { level: 2 }), block("heading", "Three", { level: 3 }),
  block("quote", "a\nb"), block("quote", "again"), block("quote", "- not a list"),
  block("list", [{ text: "first\nsec" }, { text: "ond\nthird", marks: [bold] }], { ordered: true }), block("list", "again", { ordered: true }), block("list", "x\ny"), block("list", "z\n- dash\n2. two"),
  block("divider", ""), block("divider", ""),
  block("image", "My cat", { src: "https://example.com/a (cat).jpg", alt: "A [cat]" }),
  block("paragraph", "Ünïcödé 日本語 🎉 — “quotes” #tag")
]

describe("our own export", () => {
  it("export, import, export again: the same files", async () => {
    const two: Block = { ...block("paragraph", "old"), activeId: "w" }
    const account = [
      post("p1", "Awkward *title* #", awkward, { tags: ["slow mornings", "snake_case", "日本"] }),
      post("p2", "", [block("paragraph", "No title")], { archived: true, updatedAt: "2026-01-02T00:00:00.000Z" }),
      post("p3", "Same", [{ ...two, variants: [...two.variants, { id: "w", source: "ai", createdAt: t, content: [{ text: "new" }] }] }], { updatedAt: "2026-01-03T00:00:00.000Z" }),
      post("p4", "Same", [block("paragraph", "#tea #time")], { updatedAt: "2026-01-04T00:00:00.000Z" }),
      post("p5", "Gone", [], { deleted: true })
    ]
    const at = new Date(t)
    const before = exportFiles(account, undefined, at)
    const store = await open()
    const report = await importFiles(store, [file("export.zip", zip(before))])
    expect(report.failed).toEqual([])
    expect(report.here).toEqual([])
    expect(report.posts.flatMap((x) => x.notes)).toEqual([])
    const after = exportFiles(await store.all(), undefined, at)
    const pages = (files: typeof before, ext: string) => Object.fromEntries(files.filter((f) => f.name.endsWith(ext)).map((f) => [f.name, f.content]))
    expect(pages(after, ".md")).toEqual(pages(before, ".md"))
    expect(Object.keys(pages(before, ".md"))).toHaveLength(4)
    const facts = (files: typeof before) => JSON.parse(files[0]!.content).posts.map((x: PostRecord) => [x.title, x.tags, x.archived])
    expect(facts(after)).toEqual(facts(before))
    // New posts, in the writer's own words, waiting to be sent.
    for (const r of await store.all()) {
      expect(["p1", "p2", "p3", "p4"]).not.toContain(r.postId)
      expect(hasUnsyncedChanges(r)).toBe(true)
      expect(r.blocks.every((b) => b.variants.length === 1 && b.variants[0]!.source === "human")).toBe(true)
    }
  })

  it("any text with any marks reads back as it was written", () => {
    // A small seeded generator, so a failure can be repeated.
    let seed = 7
    const rand = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n
    const bits = ["a", "word", " ", " ", "*", "_", "`", "[", "]", "(", ")", "!", "<b>", "&amp;", "#", "-", "1.", "|", "\\", "~", "é", "🎉", "\n", ":", "\"", "https://x.example", ">", "=", "+", "<https://y.example>", "^1"]
    const marks = [[], [], [bold], [italic], [code], [bold, italic], [link("https://a.example/x_y*z")], [link("https://b.example"), bold], [code, bold]]
    const types: Array<BlockType> = ["paragraph", "paragraph", "quote", "list", "heading"]
    for (let k = 0; k < 1500; k++) {
      const blocks = Array.from({ length: 1 + rand(3) }, () => block(types[rand(5)]!, Array.from({ length: 1 + rand(4) }, () => {
        const m = marks[rand(marks.length)]!
        const text = Array.from({ length: 1 + rand(5) }, () => bits[rand(bits.length)]!).join("")
        return m.length ? { text, marks: m } : { text }
      })))
      const first = markdownOf({ title: "T", tags: [], blocks })
      const back = parsePost(first, "T", { title: "T", tags: [] })
      expect(markdownOf({ title: back.title, tags: back.tags, blocks: back.blocks }), JSON.stringify(shape(blocks))).toBe(first)
    }
  }, 30_000)

  it("skips a post that is still here, and changes nothing in it", async () => {
    const store = await open()
    const mine = post("p1", "Mine", [block("paragraph", "Edited since")])
    await store.put([mine])
    const files = exportFiles([post("p1", "Mine", [block("paragraph", "As exported")]), post("p2", "Lost", [block("paragraph", "Back")])], undefined, new Date(t))
    const report = await importFiles(store, [file("a.zip", zip(files)), file("a.zip", zip(files))])
    expect(report.here).toEqual(["Mine"])
    expect(report.posts.map((x) => x.title)).toEqual(["Lost"])
    expect(await store.get("p1")).toEqual(mine)
    expect((await titles(store)).sort()).toEqual(["Lost", "Mine"])
  })

  it("says which post was damaged when it was exported", async () => {
    const files = exportFiles([post("p1", "Broken", [{ id: "b", type: "paragraph" } as unknown as Block])], undefined, new Date(t))
    const report = await importFiles(await open(), [file("a.zip", zip(files))])
    expect(report.failed).toEqual([{ name: "Broken", reason: "It was damaged when it was exported. What was left of it is in posts/broken.json." }])
  })
})

/** A zip with one file, with any of its fields wrong. */
const oneFileZip = (name: string, data: Uint8Array, o: { method?: number; size?: number; crc?: number; flags?: number; count?: number } = {}) => {
  const packed = o.method === 8 ? deflateRawSync(data) : data
  const n = new TextEncoder().encode(name)
  const common = (v: DataView, at: number) => {
    v.setUint16(at, 20, true)
    v.setUint16(at + 2, 0x800 | (o.flags ?? 0), true)
    v.setUint16(at + 4, o.method ?? 0, true)
    v.setUint32(at + 10, o.crc ?? crc32(data), true)
    v.setUint32(at + 14, packed.length, true)
    v.setUint32(at + 18, o.size ?? data.length, true)
    v.setUint16(at + 22, n.length, true)
  }
  const local = new DataView(new ArrayBuffer(30))
  local.setUint32(0, 0x04034b50, true)
  common(local, 4)
  const dir = new DataView(new ArrayBuffer(46))
  dir.setUint32(0, 0x02014b50, true)
  common(dir, 6)
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(10, o.count ?? 1, true)
  end.setUint32(12, 46 + n.length, true)
  end.setUint32(16, 30 + n.length + packed.length, true)
  return file("x.zip", new Blob([local.buffer, n, new Uint8Array(packed), dir.buffer, n, end.buffer]) as unknown as BlobPart)
}
const bytes = (s: string) => new TextEncoder().encode(s)

describe("files from strangers", () => {
  it("reads a compressed zip, ignoring folders, hidden files and paths that climb out", async () => {
    const store = await open()
    expect(await importFiles(store, [oneFileZip("../../etc/2020-01-02-my-post.md", bytes("Hello"), { method: 8 })])).toMatchObject({ posts: [{ title: "my post", notes: [] }], failed: [], others: 0 })
    const mac = zip([{ name: "blog/a.md", content: "# A" }, { name: "__MACOSX/blog/._a.md", content: "junk" }, { name: "blog/a.png", content: "png" }])
    expect(await importFiles(store, [file("b.zip", mac)])).toMatchObject({ posts: [{ title: "A" }], others: 1, failed: [] })
  })

  it("stops a zip that unpacks to more than it says, or is damaged, locked or packed oddly", async () => {
    const store = await open()
    const bomb = new Uint8Array(4 * 1024 * 1024)
    const reason = async (f: File) => (await importFiles(store, [f])).failed[0]?.reason
    expect(await reason(oneFileZip("a.md", bomb, { method: 8, size: 100 }))).toBe("The zip file is damaged. Try making it again.")
    expect(await reason(oneFileZip("a.md", bomb, { method: 8 }))).toBe("It is over 2 MB, more than one post can hold. Split it into smaller files.")
    expect(await reason(oneFileZip("a.md", bytes("x"), { crc: 1 }))).toBe("The zip file is damaged. Try making it again.")
    expect(await reason(oneFileZip("a.md", bytes("x"), { flags: 1 }))).toBe("It is locked with a password.")
    expect(await reason(oneFileZip("a.md", bytes("x"), { method: 12 }))).toBe("It is packed in a way this app can't read.")
    expect(await reason(oneFileZip("a.md", bytes("x"), { count: 0xffff }))).toBe("The zip file has too many files in it. Make a smaller one with only the .md files.")
    expect(await reason(file("a.zip", "PK\x03\x04 cut short"))).toBe("The zip file is damaged. Try making it again.")
    expect(await reason(file("a.docx", zip([{ name: "word/document.xml", content: "x" }])))).toBe("There are no Markdown files (.md) in it.")
    expect(await store.all()).toEqual([])
  })

  it("copes with odd encodings and turns away what isn't text", async () => {
    const store = await open()
    const report = await importFiles(store, [
      file("bom.md", "\ufeff# Café"), file("crlf.md", "# A\r\n\r\nb\r\nc"),
      file("utf16.md", new Uint8Array([0xff, 0xfe, 0x23, 0, 0x20, 0, 0xe9, 0])), file("old.md", new Uint8Array([0x23, 0x20, 0x63, 0x61, 0x66, 0xe9])),
      file("binary.md", new Uint8Array([1, 0, 2])), file("empty.md", " \n"), file("photo.jpg", "x"), file("big.md", "x".repeat(MAX_FILE_BYTES + 1))
    ])
    expect(report.posts.map((x) => [x.title, x.notes])).toEqual([["Café", []], ["A", []], ["é", []], ["café", ["The file wasn't saved as UTF-8, so check its accents and quotes."]]])
    expect(report.failed.map((f) => [f.name, f.reason.split(".")[0]])).toEqual([
      ["photo.jpg", "It isn't a Markdown file ("], ["big.md", "It is over 2 MB, more than one post can hold"], ["binary.md", "It isn't a text file"], ["empty.md", "It is empty"]
    ])
  })

  it("splits a paragraph longer than a block may be, and the server takes the result", () => {
    const long = `${"word ".repeat(60_000)}**${"b".repeat(150_000)}** ${"*x* ".repeat(8000)}end`
    const r = parse(long)
    expect(r.blocks.length).toBeGreaterThan(5)
    expect(texts(r.blocks).join("")).toBe(`${"word ".repeat(60_000)}${"b".repeat(150_000)} ${"x ".repeat(8000)}end`)
    for (const b of r.blocks) {
      expect(texts([b])[0]!.length).toBeLessThanOrEqual(MAX_BLOCK_CHARS)
      expect(JSON.stringify(b).length).toBeLessThanOrEqual(MAX_BLOCK_BYTES)
    }
    expect(postProblem({ title: r.title, blocks: r.blocks })).toBeNull()
    Schema.decodeUnknownSync(SyncRequest)({ title: r.title, tags: r.tags, order: r.blocks.map((b) => b.id), ops: r.blocks.map((b) => ({ opId: b.id, blockId: b.id, baseRev: 0, block: b })) })
  })

  it("reads hostile text in reasonable time", () => {
    const size = 100_000
    for (const s of ["*a ", "**a _b ", "[", "![", "[a](", "[a](x \"", "`", "`` ` ", "<b>", "</b>", "<", "<a href=\"", "> ", "- ", "#", " #", "\\", "&", "|", "-", "a\n", "[a]: ", "*a* ", "a** b", "(", "***", "[x](https://a.example)", "~~~\n", "1. ", "\t", "[[a](/b)"]) {
      for (const text of [s.repeat(Math.ceil(size / s.length)), `# ${s.repeat(Math.ceil(size / s.length))}x`]) {
        const from = performance.now()
        parse(text)
        expect(performance.now() - from, JSON.stringify(s)).toBeLessThan(2000)
      }
    }
  }, 60_000)

  it("adds nothing when the account has no room, and says why", async () => {
    const store = await open()
    await store.put(Array.from({ length: 1999 }, (_, i) => post(`p${i}`, "x", [])))
    await expect(importFiles(store, [file("a.md", "a"), file("b.md", "b")])).rejects.toThrow("An account can hold 2,000 posts. You have 1,999, and this would add 2. Nothing was imported.")
    expect(await store.all()).toHaveLength(1999)
  })

  it("refuses a file with more blocks than a post may have", async () => {
    const report = await importFiles(await open(), [file("a.md", "x\n\n".repeat(2001))])
    expect(report.failed).toEqual([{ name: "a.md", reason: "It has 2,001 blocks, and a post can hold 2,000. Split it into smaller files." }])
  })
})

describe("several files", () => {
  it("puts the newest original on top, and lists links between them", async () => {
    const store = await open()
    const report = await importFiles(store, [
      file("2021-05-05-new.md", "---\ndate: 2021-05-05\n---\nSee [old](https://my.blog/2019/old/) and [x](https://my.blog/about)"),
      file("old.md", "---\ndate: 2019-01-01\n---\nOld")
    ])
    expect(await titles(store)).toEqual(["new", "old"])
    expect(report.posts.find((x) => x.title === "new")!.notes).toEqual(["Links to other imported posts, at their old address: https://my.blog/2019/old/."])
  })

  it("importing a plain file twice makes a second copy", async () => {
    const store = await open()
    for (let i = 0; i < 2; i++) await importFiles(store, [file("a.md", "# A")])
    expect(await titles(store)).toEqual(["A", "A"])
  })
})
