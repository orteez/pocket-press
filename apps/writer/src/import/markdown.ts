import { newId, nowIso } from "@pocketpress/editor/ids"
import { MAX_TITLE_LENGTH, MAX_TAG_LENGTH, normalizeTag, normalizeTags, plainText, tagSlug, type Block, type BlockType, type TextRun } from "@pocketpress/schema"
import { tagLine, titleLine } from "../export/markdown.ts"
import { defKey, inline, targetAt, unescape, type Context } from "./inline.ts"

/**
 * A Markdown file as a post. Paragraphs, headings, quotes, simple lists, dividers and pictures become
 * blocks. Tables, code blocks, HTML, footnotes and nested lists have no block to go in: they stay as the
 * text they were in the file, and `notes` tells the writer which posts to look at. Nothing is executed or
 * rendered as HTML: the result is only text and marks.
 */

export interface Imported {
  readonly title: string
  readonly tags: ReadonlyArray<string>
  readonly blocks: ReadonlyArray<Block>
  /** From the front matter, as epoch ms. */
  readonly date: number | undefined
  /** What the writer should check, one sentence each. */
  readonly notes: Array<string>
  /** Web links in it, to find the ones between imported posts. */
  readonly links: ReadonlySet<string>
}

/** What our own export's manifest says about the file. */
export interface OwnFile {
  readonly title: string
  readonly tags: ReadonlyArray<string>
}

type Token =
  /** Text that may hold marks. */
  | { readonly kind: "text"; readonly type: "paragraph" | "heading" | "quote"; readonly level: number; readonly text: string }
  | { readonly kind: "list"; readonly ordered: boolean; readonly items: ReadonlyArray<string> }
  | { readonly kind: "divider" }
  /** Kept exactly as written. */
  | { readonly kind: "raw"; readonly type: "paragraph" | "quote"; readonly text: string; readonly why: string }
  | { readonly kind: "def"; readonly name: string; readonly href: string; readonly text: string; readonly titled: boolean }

/** Tabs at the start of a line count as up to four spaces, and one after a list marker as one. */
const detab = (raw: string): string => {
  const line = raw.replace(/^(\s{0,9}(?:[-*+]|\d{1,9}[.)]))\t/, "$1 ")
  if (!/^ *\t/.test(line)) return line
  let width = 0
  let i = 0
  for (; line[i] === " " || line[i] === "\t"; i++) width += line[i] === "\t" ? 4 - (width % 4) : 1
  return " ".repeat(width) + line.slice(i)
}
const indentOf = (l: string) => l.length - l.trimStart().length

const FENCE = /^ {0,3}(?:(`{3,})[^`]*$|(~{3,}))/
const HEADING = /^ {0,3}(#{1,6})(?=[ \t]|$)/
const ITEM = /^ {0,3}([-*+]|\d{1,9}[.)])(?: {1,4}(?=\S)| *$| )/
const QUOTE = /^ {0,3}>/
const FOOTNOTE = /^ {0,3}\[\^[^\]\s]+\]:/
const DEF = /^ {0,3}\[((?:\\.|[^\\[\]])+)\]:[ \t]*(?:<([^<>]*)>|(\S+))(?:[ \t]+(?:"([^"]*)"|'([^']*)'|\(([^()]*)\)))?[ \t]*$/
const HTML = /^ {0,3}<(?:(script|style|pre|textarea)\b|(!--)|\/?(?:address|article|aside|blockquote|center|details|div|dl|dt|dd|fieldset|figure|figcaption|footer|form|h[1-6]|header|hr|iframe|img|li|main|nav|object|ol|p|picture|section|summary|svg|table|tbody|td|tfoot|th|thead|tr|ul|video|audio|embed)\b)/i
const isRule = (l: string) => indentOf(l) < 4 && /^(?:-{3,}|\*{3,}|_{3,})$/.test(l.replace(/[ \t]/g, ""))
const isTableRule = (l: string | undefined): boolean => l !== undefined && l.includes("|") && l.includes("-") && /^[\s|:-]+$/.test(l)

/** Whether a line starts something new even right after a line of text. */
const interrupts = (l: string): boolean => {
  if (FENCE.test(l) || HEADING.test(l) || QUOTE.test(l) || HTML.test(l) || isRule(l)) return true
  const item = ITEM.exec(l)
  return item !== null && l.length > item[0].length && (!/\d/.test(item[1]!) || parseInt(item[1]!, 10) === 1)
}

const tokenize = (lines: ReadonlyArray<string>): Array<Token> => {
  const out: Array<Token> = []
  const n = lines.length
  let i = 0
  /** Keep lines up to `end` as they are. */
  const keep = (end: number, why: string) => {
    while (end > i + 1 && !lines[end - 1]!.trim()) end--
    out.push({ kind: "raw", type: "paragraph", text: lines.slice(i, end).join("\n"), why })
    i = end
  }
  while (i < n) {
    const line = detab(lines[i]!)
    if (!line.trim()) {
      i++
      continue
    }
    let end = i + 1

    if (line.startsWith("    ")) {
      while (end < n && (!lines[end]!.trim() || detab(lines[end]!).startsWith("    "))) end++
      keep(end, "code blocks")
      continue
    }
    const fence = FENCE.exec(line)
    if (fence) {
      const mark = (fence[1] ?? fence[2])!
      const closes = (l: string) => indentOf(l) < 4 && l.trim().length >= mark.length && l.trim() === mark[0]!.repeat(l.trim().length)
      while (end < n && !closes(lines[end]!)) end++
      keep(Math.min(n, end + 1), "code blocks")
      continue
    }
    const html = HTML.exec(line)
    if (html) {
      const until = html[1] ? `</${html[1].toLowerCase()}` : html[2] ? "-->" : null
      if (until) {
        end = i
        while (end < n && !lines[end]!.toLowerCase().includes(until)) end++
        end = Math.min(n, end + 1)
      } else while (end < n && lines[end]!.trim()) end++
      keep(end, "HTML")
      continue
    }
    if (isRule(line)) {
      out.push({ kind: "divider" })
      i++
      continue
    }
    const heading = HEADING.exec(line)
    if (heading) {
      let text = line.slice(heading[0].length).trim()
      // A closing row of `#` is decoration, unless it touches a word.
      let e = text.length
      while (text[e - 1] === "#") e--
      if (e === 0 || /\s/.test(text[e - 1]!)) text = text.slice(0, e).trimEnd()
      if (text) out.push({ kind: "text", type: "heading", level: heading[1]!.length, text })
      i++
      continue
    }
    if (FOOTNOTE.test(line)) {
      while (end < n && lines[end]!.trim() && !FOOTNOTE.test(lines[end]!)) end++
      keep(end, "footnotes")
      continue
    }

    if (QUOTE.test(line)) {
      const inner: Array<string> = []
      let open = false
      for (end = i; end < n; end++) {
        const l = detab(lines[end]!)
        const mark = QUOTE.exec(l)
        if (mark) {
          const text = l.slice(mark[0].length).replace(/^ /, "")
          inner.push(text)
          open = text.trim() !== "" && !interrupts(text)
        } else if (open && l.trim() && !interrupts(l)) inner.push(l)
        else break
      }
      // One quote holds text only, so a quote around a list or another quote stays as written.
      const tokens = inner.some((l) => QUOTE.test(l)) ? null : tokenize(inner)
      if (tokens?.every((t) => t.kind === "def" || (t.kind === "text" && t.type === "paragraph"))) {
        for (const t of tokens) out.push(t.kind === "text" ? { ...t, type: "quote" } : t)
      } else out.push({ kind: "raw", type: "quote", text: inner.join("\n").trimEnd(), why: "quotes with more than text in them" })
      i = end
      continue
    }

    const first = ITEM.exec(line)
    if (first) {
      const kind = first[1]!.at(-1)!
      const ordered = /\d/.test(first[1]!)
      const items: Array<Array<string>> = []
      // One list block has one level, starts at 1 and holds one paragraph an item.
      let odd = ordered && parseInt(first[1]!, 10) !== 1
      let width = 0
      let gap = false
      for (let k = i; k < n; k++) {
        const l = detab(lines[k]!)
        if (!l.trim()) {
          gap = true
          continue
        }
        const item = ITEM.exec(l)
        if (item && (k === i || indentOf(l) < width)) {
          if (item[1]!.at(-1) !== kind || (k > i && isRule(l))) break
          width = item[0].length
          const text = l.slice(width)
          if (interrupts(text) || text.startsWith("   ")) odd = true
          items.push([text])
        } else if (indentOf(l) >= width) {
          if (gap || interrupts(l.slice(width)) || isTableRule(l)) odd = true
          items.at(-1)!.push(l)
        } else if (!gap && !interrupts(l)) items.at(-1)!.push(l)
        else break
        gap = false
        end = k + 1
      }
      if (odd) keep(end, "nested or unusual lists")
      else {
        const texts = items.map((x) => x.join("\n").trim()).filter(Boolean)
        if (texts.length > 0) out.push({ kind: "list", ordered, items: texts })
        i = end
      }
      continue
    }

    if (line.includes("|") && isTableRule(lines[i + 1])) {
      while (end < n && lines[end]!.trim()) end++
      keep(end, "tables")
      continue
    }

    const def = line.length < 4000 ? DEF.exec(line) : null
    if (def) {
      out.push({ kind: "def", name: defKey(def[1]!), href: unescape(def[2] ?? def[3]!), text: line.trim(), titled: Boolean(def[4] ?? def[5] ?? def[6]) })
      i++
      continue
    }

    const text = [line]
    let level = 0
    for (; end < n; end++) {
      const l = detab(lines[end]!)
      if (!l.trim()) break
      if (indentOf(l) < 4 && /^(?:=+|-+)$/.test(l.trim())) {
        level = l.trim()[0] === "=" ? 1 : 2
        end++
        break
      }
      if (interrupts(l) || FOOTNOTE.test(l) || (l.includes("|") && isTableRule(lines[end + 1]))) break
      text.push(l)
    }
    out.push({ kind: "text", type: level ? "heading" : "paragraph", level, text: text.join("\n") })
    i = end
  }
  return out
}

// ---- Front matter ----

interface FrontMatter {
  readonly fields: ReadonlyMap<string, ReadonlyArray<string>>
  /** The lines after it. */
  readonly rest: ReadonlyArray<string>
}

/** `---` and `key: value` lines (or `+++` and `key = value`) at the top. Anything else there is text. */
const frontMatter = (lines: ReadonlyArray<string>): FrontMatter | null => {
  const mark = lines[0]?.trimEnd()
  if (mark !== "---" && mark !== "+++") return null
  const end = lines.findIndex((l, i) => i > 0 && (l.trimEnd() === mark || (mark === "---" && l.trimEnd() === "...")))
  if (end < 2) return null
  const fields = new Map<string, Array<string>>()
  let current: Array<string> | undefined
  for (const l of lines.slice(1, end)) {
    if (!l.trim() || /^\s*#/.test(l)) continue
    const field = (mark === "---" ? /^([\w-]+)\s*:(?:\s+(.*)|)$/ : /^([\w-]+)\s*=\s*(.*)$/).exec(l)
    if (field) fields.set(field[1]!.toLowerCase(), current = [(field[2] ?? "").trim()])
    else if (current && /^[\s\-\]}[]/.test(l)) current.push(l.trim())
    else return null
  }
  return fields.size > 0 ? { fields, rest: lines.slice(end + 1) } : null
}

const scalar = (v: string): string => {
  const quoted = /^"((?:\\.|[^"\\])*)"|^'((?:''|[^'])*)'/.exec(v)
  if (quoted) return quoted[1] !== undefined ? quoted[1].replace(/\\(["\\/])/g, "$1") : quoted[2]!.replace(/''/g, "'")
  const comment = v.indexOf(" #")
  return (comment < 0 ? v : v.slice(0, comment)).trim()
}
const oneValue = (v: ReadonlyArray<string> | undefined): string =>
  !v ? "" : /^[|>][+-]?$/.test(v[0]!) || !v[0] ? v.slice(1).join(" ") : v.length > 1 && !/^["'[{]/.test(v[0]) ? v.join(" ") : scalar(v.join(" "))
const listValue = (v: ReadonlyArray<string> | undefined): Array<string> => {
  if (!v) return []
  const [first = "", ...more] = v
  const parts = first && !first.startsWith("[") ? scalar(first).split(",") : first ? v.join(" ").replace(/^\[|\]\s*(#.*)?$/g, "").split(",").map((x) => scalar(x.trim())) : more.map((x) => scalar(x.replace(/^-\s*/, "")))
  return parts.map((x) => x.trim()).filter(Boolean)
}

// ---- Blocks ----

/** Well under MAX_BLOCK_CHARS, MAX_BLOCK_BYTES and the pieces a version may have (resilience.ts), whatever the text is. */
const BLOCK_COST = 60_000
const MAX_RUNS = 2000

const makeBlock = (type: BlockType, content: ReadonlyArray<TextRun>, attrs?: Record<string, unknown>): Block => {
  const activeId = newId("v_")
  return { id: newId("b_"), type, ...(attrs ? { attrs } : {}), variants: [{ id: activeId, content, source: "human", createdAt: nowIso() }], activeId, rev: 0 }
}

/** Where to cut a long text: at a line, else a word, never inside an emoji. */
const cutAt = (text: string, max: number): number => {
  if (text.length <= max) return text.length
  for (const c of ["\n", " "]) {
    const i = text.lastIndexOf(c, max - 1)
    if (i > max / 2) return i + 1
  }
  return /[\ud800-\udbff]/.test(text[max - 1]!) ? max - 1 : max
}

/** Text as one block, or several when it's longer than a block may be. */
const blocksFor = (type: BlockType, runs: ReadonlyArray<TextRun>, attrs?: Record<string, unknown>): Array<Block> => {
  const out: Array<Block> = []
  let content: Array<TextRun> = []
  let cost = 0
  const flush = () => {
    if (content.some((r) => r.text.trim())) out.push(makeBlock(type, content, attrs))
    content = []
    cost = 0
  }
  for (const run of runs) {
    for (let rest = run.text; rest;) {
      const cut = cutAt(rest, BLOCK_COST / 3)
      const piece = { ...run, text: rest.slice(0, cut) }
      rest = rest.slice(cut)
      const size = JSON.stringify(piece).length
      if (content.length > 0 && (cost + size > BLOCK_COST || content.length >= MAX_RUNS)) flush()
      content.push(piece)
      cost += size
    }
  }
  flush()
  return out
}

/** A line that is only a picture, as an image block. It keeps its outside address: pictures aren't copied in yet. */
const pictureOf = (line: string, own: boolean, ctx: Context): Block | null => {
  const l = line.trim()
  const alt = l.startsWith("![") ? /^!\[((?:\\.|[^\\[\]])*)\]/.exec(l.slice(0, 2000)) : null
  const target = alt ? targetAt(l, alt[0].length) : null
  if (!alt || !target || target.end !== l.length || target.href.length > 2000) return null
  if (!/^https?:\/\/./i.test(target.href) && !(own && /^\/(?![/\\])/.test(target.href))) return null
  const words = plainText(inline(alt[1]!, ctx))
  return makeBlock("image", target.title ? [{ text: target.title }] : [], { src: target.href, ...(words ? { alt: words } : {}) })
}

const listed = (items: Iterable<string>, max = 10): string => {
  const all = [...items]
  return all.slice(0, max).join(", ") + (all.length > max ? ` and ${all.length - max} more` : "")
}

/** Hashtags alone on the line under the title, one word each. */
const HASHTAGS = /^#[^\s#]+(?: #[^\s#]+)*$/
const tagsIn = (text: string): Array<string> | null => {
  if (!HASHTAGS.test(text)) return null
  const tags = text.split(" ").map((t) => unescape(t.slice(1)))
  return tags.every((t) => /\p{L}/u.test(t) && t.length <= MAX_TAG_LENGTH && normalizeTag(t) !== "") && normalizeTags(tags).length === tags.length ? tags : null
}

/** `fallbackTitle` comes from the file's name. `own` when the file is from our own export. */
export const parsePost = (source: string, fallbackTitle: string, own?: OwnFile): Imported => {
  const lines = source.replace(/\r\n?/g, "\n").replace(/\0/g, "\ufffd").split("\n")
  const matter = own ? null : frontMatter(lines)
  const tokens = tokenize(matter?.rest ?? lines)
  const defs = new Map<string, string>()
  for (const t of tokens) if (t.kind === "def" && !defs.has(t.name)) defs.set(t.name, t.href)
  const ctx: Context = { defs, usedDefs: new Set(), kept: new Set(), oldLinks: new Set(), links: new Set(), titles: false }
  const notes: Array<string> = []

  // The title: from the front matter, else the first `#` heading, else the file's name.
  const heading = tokens.findIndex((t) => t.kind === "text" && t.type === "heading" && t.level === 1)
  const headingToken = tokens[heading]
  const headingText = headingToken?.kind === "text" ? plainText(inline(headingToken.text, ctx)).replace(/\s+/g, " ").trim() : ""
  /** A title is plain text: a heading with a link in it stays, so the address isn't lost. */
  const linked = headingToken?.kind === "text" && inline(headingToken.text, ctx).some((r) => r.marks?.some((m) => m.type === "link"))
  let title = oneValue(matter?.fields.get("title")).trim()
  let rawTags = listValue(matter?.fields.get("tags"))
  if (heading === 0 && !linked && (!title || title === headingText)) {
    title ||= own && lines[0] === titleLine(own.title) ? own.title : headingText
    tokens.shift()
    const under = tokens[0]
    if (under?.kind === "text" && under.type === "paragraph" && rawTags.length === 0) {
      const tags = own && own.tags.length > 0 && under.text === tagLine(own.tags) ? own.tags : tagsIn(under.text)
      if (tags) {
        rawTags = [...tags]
        tokens.shift()
      }
    }
  } else title ||= headingText
  if (!title && !own) title = fallbackTitle
  const blocks: Array<Block> = []
  if (title.length > MAX_TITLE_LENGTH) {
    blocks.push(...blocksFor("paragraph", [{ text: title }]))
    title = title.slice(0, cutAt(title, MAX_TITLE_LENGTH)).trim()
    notes.push("Its title was too long, so it was shortened. The whole title is the first paragraph.")
  }
  const tags = normalizeTags(rawTags)
  const slugs = new Set(tags.map(tagSlug))
  const lostTags = rawTags.filter((t) => [...t].length > MAX_TAG_LENGTH || !slugs.has(tagSlug(normalizeTag(t))))
  if (lostTags.length > 0) notes.push(`Tags that didn't fit: ${listed(lostTags.map((t) => t.slice(0, 60)))}.`)

  /** Unused `[name]: address` lines are only known once everything else is read. */
  const made = tokens.map((t): Array<Block> => {
    switch (t.kind) {
      case "def": return []
      case "divider": {
        // As the editor writes them: a divider has no text of its own.
        const id = newId("b_")
        return [{ id, type: "divider", variants: [{ id: `${id}_v`, content: [], source: "human", createdAt: new Date(0).toISOString() }], activeId: `${id}_v`, rev: 0 }]
      }
      case "raw": {
        ctx.kept.add(t.why)
        return blocksFor(t.type, [{ text: t.text }])
      }
      case "list": {
        const runs = t.items.flatMap((item, i): Array<TextRun> => [...(i > 0 ? [{ text: "\n" }] : []), ...inline(item, ctx, " ")])
        // Neighbours without marks are one run, as the editor keeps them.
        const joined = runs.reduce<Array<TextRun>>((all, r) => {
          const last = all.at(-1)
          if (last && JSON.stringify(last.marks) === JSON.stringify(r.marks)) all[all.length - 1] = { ...last, text: last.text + r.text }
          else all.push(r)
          return all
        }, [])
        return blocksFor("list", joined, t.ordered ? { ordered: true } : undefined)
      }
      case "text": {
        if (t.type === "heading") return blocksFor("heading", inline(t.text.replace(/\n/g, " "), ctx, " "), { level: Math.min(3, Math.max(2, t.level)) })
        if (t.type === "paragraph" && t.text.includes("![")) {
          const pictures = t.text.split("\n").map((l) => pictureOf(l, own !== undefined, ctx))
          if (pictures.every((p) => p !== null)) return pictures
        }
        return blocksFor(t.type, inline(t.text, ctx))
      }
    }
  })
  tokens.forEach((t, i) => {
    if (t.kind === "def" && (!ctx.usedDefs.has(t.name) || defs.get(t.name) !== t.href)) {
      ctx.kept.add("link addresses nothing used")
      blocks.push(...blocksFor("paragraph", [{ text: t.text }]))
    } else if (t.kind === "def") ctx.titles ||= t.titled
    else for (const b of made[i]!) blocks.push(b)
  })

  if (ctx.kept.size > 0) notes.push(`Kept as plain text: ${listed(ctx.kept)}.`)
  if (!own && blocks.some((b) => b.type === "image")) notes.push("Its pictures still load from their old address.")
  if (ctx.oldLinks.size > 0 && !own) notes.push(`Links that pointed inside the old site: ${listed(ctx.oldLinks)}.`)
  if (ctx.titles) notes.push("The hover text of its links was left out.")
  const left = [...(matter?.fields ?? [])].filter(([k, v]) => !["title", "tags", "date"].includes(k) && v.some(Boolean)).map(([k]) => k)
  if (left.length > 0) notes.push(`Left out from the top of the file: ${listed(left)}.`)
  const when = Date.parse(oneValue(matter?.fields.get("date")))
  return { title, tags, blocks, notes, links: ctx.links, date: Number.isFinite(when) ? when : undefined }
}
