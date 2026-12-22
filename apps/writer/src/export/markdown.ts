import { safeHref } from "@pocketpress/renderer"
import { resolveBlock, type Block, type Mark, type TextRun } from "@pocketpress/schema"
import type { PostRecord } from "../local/store.ts"

/**
 * A post as Markdown (CommonMark), using the version in use of each block. The writer's words
 * must read back exactly: anything Markdown would take as syntax is escaped, and where `*` can't
 * express a mark (CommonMark's flanking rules) the HTML tag is used, which Markdown allows.
 */

type Inline = Exclude<Mark, { type: "alt" }>

interface Segment {
  text: string
  marks: Array<Inline>
}

type Token =
  | { readonly kind: "text"; text: string }
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "open" | "close"; readonly mark: Inline; html: boolean }

const keyOf = (m: Inline): string => (m.type === "link" ? `link ${m.href}` : m.type)

/** The runs of one line, with unsafe links dropped (their text stays) and equal neighbours joined. */
const segmentsOf = (runs: ReadonlyArray<TextRun>): Array<Segment> => {
  const out: Array<Segment> = []
  for (const run of runs) {
    if (!run.text) continue
    const marks: Array<Inline> = []
    for (const m of run.marks ?? []) {
      // Spaces set as code say nothing, and Markdown can't end a line with them.
      if (m.type === "alt" || marks.some((x) => x.type === m.type) || (m.type === "code" && !run.text.trim())) continue
      if (m.type !== "link") marks.push(m)
      else {
        const href = safeHref(m.href)
        if (href) marks.push({ type: "link", href })
      }
    }
    const last = out.at(-1)
    if (last && last.marks.map(keyOf).sort().join("\n") === marks.map(keyOf).sort().join("\n")) last.text += run.text
    else out.push({ text: run.text, marks })
  }
  return out
}

/** Open and close marks around the text. A mark that reaches further is opened further out. */
const tokensOf = (segments: ReadonlyArray<Segment>): Array<Token> => {
  const tokens: Array<Token> = []
  const open: Array<Inline> = []
  const reach = (from: number, key: string) => {
    let i = from
    while (i < segments.length && segments[i]!.marks.some((m) => keyOf(m) === key)) i++
    return i
  }
  const closeTo = (depth: number) => {
    while (open.length > depth) tokens.push({ kind: "close", mark: open.pop()!, html: false })
  }
  segments.forEach((s, i) => {
    const wanted = new Set(s.marks.filter((m) => m.type !== "code").map(keyOf))
    let keep = 0
    while (keep < open.length && wanted.has(keyOf(open[keep]!))) keep++
    closeTo(keep)
    const still = new Set(open.map(keyOf))
    s.marks
      .filter((m) => m.type !== "code" && !still.has(keyOf(m)))
      .sort((a, b) => reach(i, keyOf(b)) - reach(i, keyOf(a)))
      .forEach((mark) => {
        open.push(mark)
        tokens.push({ kind: "open", mark, html: false })
      })
    tokens.push({ kind: s.marks.some((m) => m.type === "code") ? "code" : "text", text: s.text })
  })
  closeTo(0)
  return tokens
}

/** `** bold **` isn't bold: move spaces at the edge of a mark outside it. */
const moveSpacesOut = (tokens: Array<Token>): Array<Token> => {
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!
    if (t.kind !== "open") continue
    let j = i + 1
    while (tokens[j]?.kind === "open") j++
    const inner = tokens[j]
    if (inner?.kind !== "text") continue
    const space = /^\s+/.exec(inner.text)?.[0]
    if (!space) continue
    inner.text = inner.text.slice(space.length)
    tokens.splice(i, 0, { kind: "text", text: space })
    i++
  }
  for (let i = tokens.length - 1; i >= 0; i--) {
    const t = tokens[i]!
    if (t.kind !== "close") continue
    let j = i - 1
    while (tokens[j]?.kind === "close") j--
    const inner = tokens[j]
    if (inner?.kind !== "text") continue
    const space = /\s+$/.exec(inner.text)?.[0]
    if (!space) continue
    inner.text = inner.text.slice(0, -space.length)
    tokens.splice(i + 1, 0, { kind: "text", text: space })
  }
  // A mark left around nothing (it covered only spaces) is dropped.
  const out: Array<Token> = []
  for (const t of tokens) {
    if (t.kind === "text" && !t.text) continue
    const last = out.at(-1)
    if (t.kind === "close" && last?.kind === "open" && keyOf(last.mark) === keyOf(t.mark)) out.pop()
    else out.push(t)
  }
  return out
}

/** Text that Markdown would otherwise read as syntax. What only matters at the start of a line is `escapeStart`'s. */
const escapeText = (s: string): string =>
  s
    .replace(/[\\`*[\]<~|]/g, "\\$&")
    // `snake_case` is left alone: an underscore between letters never emphasises.
    .replace(/_/g, (u, i: number, all: string) => (/[\p{L}\p{N}]/u.test(all[i - 1] ?? "") && /[\p{L}\p{N}]/u.test(all[i + 1] ?? "") ? u : "\\_"))
    .replace(/&(?=#?\w+;)/g, "\\&")

const escapeStart = (line: string): string =>
  line.replace(/^[#>+=-]/, "\\$&").replace(/^(\d{1,9})([.)])(?=\s|$)/, "$1\\$2")

const codeSpan = (s: string): string => {
  const runs = new Set((s.match(/`+/g) ?? []).map((r) => r.length))
  let n = 1
  while (runs.has(n)) n++
  const fence = "`".repeat(n)
  const pad = s.startsWith("`") || s.endsWith("`") || (s.startsWith(" ") && s.endsWith(" ") && s.trim() !== "") ? " " : ""
  return `${fence}${pad}${s}${pad}${fence}`
}

const linkTarget = (href: string): string =>
  href.replace(/[\s()<>\\]/g, (c) => (c === "(" ? "%28" : c === ")" ? "%29" : encodeURIComponent(c))).replace(/&(?=#?\w+;)/g, "\\&")

const written = (t: Token): string => {
  if (t.kind === "text") return escapeText(t.text)
  if (t.kind === "code") return codeSpan(t.text)
  if (t.mark.type === "link") {
    if (!t.html) return t.kind === "open" ? "[" : `](${linkTarget(t.mark.href)})`
    return t.kind === "open" ? `<a href="${t.mark.href.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}">` : "</a>"
  }
  const bold = t.mark.type === "bold"
  if (!t.html) return bold ? "**" : "*"
  return `<${t.kind === "close" ? "/" : ""}${bold ? "strong" : "em"}>`
}

const isStar = (t: Token | undefined): t is Extract<Token, { kind: "open" | "close" }> =>
  (t?.kind === "open" || t?.kind === "close") && t.mark.type !== "link" && !t.html

const space = (c: string) => c === "" || /\s/u.test(c)
/**
 * Whether a delimiter with `inside` on the marked side and `outside` on the other opens or closes.
 * Markdown readers differ on whether symbols and emoji count as punctuation, so this is strict.
 */
const flanks = (inside: string, outside: string) =>
  !space(inside) && (!/[\p{P}\p{S}]/u.test(inside) || space(outside) || /\p{P}/u.test(outside))

/** Whether any reader might take that delimiter for one, which is lenient where `flanks` is strict. */
const mightFlank = (inside: string, outside: string) =>
  !space(inside) && (!/\p{P}/u.test(inside) || space(outside) || /[\p{P}\p{S}]/u.test(outside))

/** Turn to HTML tags every bold or italic whose `*` wouldn't be read as written. */
const useHtmlWhereNeeded = (tokens: Array<Token>) => {
  // The closing token of each opening one, so both change together.
  const partner = new Map<Token, Token>()
  const stack: Array<Token> = []
  for (const t of tokens) {
    if (t.kind === "open") stack.push(t)
    else if (t.kind === "close") {
      const o = stack.pop()!
      partner.set(o, t)
      partner.set(t, o)
    }
  }
  const toHtml = (t: Token) => {
    for (const x of [t, partner.get(t)!]) if (x.kind === "open" || x.kind === "close") x.html = true
  }
  for (let changed = true; changed;) {
    changed = false
    /** `*` marks still open before the group. */
    let enclosing = 0
    for (let i = 0; i < tokens.length; i++) {
      if (!isStar(tokens[i])) continue
      let end = i
      while (isStar(tokens[end + 1])) end++
      const group = tokens.slice(i, end + 1) as Array<Extract<Token, { kind: "open" | "close" }>>
      const before = i > 0 ? Array.from(written(tokens[i - 1]!)).at(-1)! : ""
      const after = end + 1 < tokens.length ? Array.from(written(tokens[end + 1]!))[0]! : ""
      const opens = group.filter((t) => t.kind === "open")
      let bad: Array<Token> = []
      // `a***b` closing one mark and opening another is ambiguous.
      if (opens.length > 0 && opens.length < group.length) bad = opens
      // An opener that could also close might end the emphasis around it instead.
      else if (opens.length > 0 ? !flanks(after, before) || (enclosing > 0 && mightFlank(before, after)) : !flanks(before, after)) bad = group
      enclosing += opens.length - (group.length - opens.length)
      if (bad.length > 0) {
        bad.forEach(toHtml)
        changed = true
      }
      i = end
    }
  }
}

/** One line of text with its marks, ready to follow a list marker or start a paragraph. */
const inline = (runs: ReadonlyArray<TextRun>): string => {
  const segments = segmentsOf(runs)
  // Spaces at the ends of a line mean nothing to Markdown (four at the start would mean code).
  // Code with text keeps its own.
  const isCode = (s: Segment) => s.marks.some((m) => m.type === "code")
  while (segments[0] && !isCode(segments[0]) && !segments[0].text.trim()) segments.shift()
  if (segments[0] && !isCode(segments[0])) segments[0].text = segments[0].text.trimStart()
  while (segments.at(-1) && !isCode(segments.at(-1)!) && !segments.at(-1)!.text.trim()) segments.pop()
  const last = segments.at(-1)
  if (last && !isCode(last)) last.text = last.text.trimEnd()
  const tokens = moveSpacesOut(tokensOf(segments))
  useHtmlWhereNeeded(tokens)
  const join = () => tokens.map((t, i) => {
    const s = written(t)
    // "Wow!" followed by a link must not turn into an image.
    const next = tokens[i + 1]
    return t.kind === "text" && s.endsWith("!") && next?.kind === "open" && next.mark.type === "link" ? `${s.slice(0, -1)}\\!` : s
  }).join("")
  let out = join()
  const head = tokens[0]
  // A line starting `[…]:` defines a link reference and shows nothing. Only code inside a link can
  // leave that `]` unescaped; such a link is written as HTML.
  if (head?.kind === "open" && /^\[(\\.|[^\\[\]])*\]:/.test(out)) {
    head.html = true
    const end = tokens.find((t) => t.kind === "close" && t.mark === head.mark)
    if (end?.kind === "close") end.html = true
    out = join()
  }
  return head?.kind === "text" ? escapeStart(out) : out
}

/** Split at newlines, keeping each piece's marks. */
const linesOf = (runs: ReadonlyArray<TextRun>): Array<Array<TextRun>> => {
  const lines: Array<Array<TextRun>> = [[]]
  for (const run of runs) {
    run.text.split("\n").forEach((piece, i) => {
      if (i > 0) lines.push([])
      if (piece) lines.at(-1)!.push({ ...run, text: piece })
    })
  }
  return lines
}

/** A paragraph's or quote's lines, joined with hard breaks. Empty when there is no text. */
const prose = (runs: ReadonlyArray<TextRun>): Array<string> => {
  const lines = linesOf(runs).map(inline)
  while (lines.length > 0 && !lines[0]) lines.shift()
  while (lines.length > 0 && !lines.at(-1)) lines.pop()
  return lines.map((l, i) => (i < lines.length - 1 ? `${l}\\` : l))
}

/** A title or heading: one line, and a closing `#` is text rather than decoration. */
const oneLine = (runs: ReadonlyArray<TextRun>): string =>
  inline(runs.map((r) => ({ ...r, text: r.text.replace(/\s*\n\s*/g, " ") }))).replace(/(^|\s)(#+)$/, "$1\\$2")

/** An image block's picture, or nothing when it has no address a page would show. */
const imageOf = (attrs: Block["attrs"]): string => {
  const src = typeof attrs?.["src"] === "string" ? safeHref(attrs["src"]) : null
  if (!src || !/^(https?:|\/)/i.test(src)) return ""
  const alt = typeof attrs?.["alt"] === "string" ? attrs["alt"].replace(/\s+/g, " ").trim() : ""
  return `![${escapeText(alt)}](${linkTarget(src)})`
}

/** The blocks of a post. */
const bodyOf = (blocks: ReadonlyArray<Block>): Array<string> => {
  const out: Array<string> = []
  // Two lists in a row would read as one; the second takes the other kind of marker.
  let list: { readonly ordered: boolean; readonly other: boolean } | null = null
  for (const block of blocks) {
    const b = resolveBlock(block)
    if (b.type === "divider") {
      out.push("---")
      list = null
      continue
    }
    if (b.type === "list") {
      const items = linesOf(b.content).map(inline).filter(Boolean)
      if (items.length === 0) continue
      const ordered = b.attrs?.ordered === true
      const other: boolean = list !== null && list.ordered === ordered && !list.other
      out.push(items.map((item, i) => `${ordered ? `${i + 1}${other ? ")" : "."}` : other ? "*" : "-"} ${item}`).join("\n"))
      list = { ordered, other }
      continue
    }
    const image = b.type === "image" ? imageOf(b.attrs) : ""
    if (image) {
      out.push(image)
      list = null
    }
    let text: string
    if (b.type === "heading") {
      const level = typeof b.attrs?.level === "number" ? Math.min(6, Math.max(2, b.attrs.level)) : 2
      const heading = oneLine(b.content)
      text = heading ? `${"#".repeat(level)} ${heading}` : ""
    } else if (b.type === "quote") text = prose(b.content).map((l) => (l ? `> ${l}` : ">")).join("\n")
    else text = prose(b.content).join("\n")
    if (!text) continue
    out.push(text)
    list = null
  }
  return out
}

/** The first line of an exported post, and the line of tags under it. Import looks for exactly these. */
export const titleLine = (title: string): string => `# ${oneLine([{ text: title || "Untitled" }]) || "Untitled"}`
export const tagLine = (tags: ReadonlyArray<string>): string => tags.map((t) => `#${escapeText(t)}`).join(" ")

export const markdownOf = (r: Pick<PostRecord, "title" | "tags" | "blocks">): string => {
  const out = [titleLine(r.title)]
  if (r.tags && r.tags.length > 0) out.push(tagLine(r.tags))
  return [...out, ...bodyOf(r.blocks)].join("\n\n") + "\n"
}
