import { safeHref } from "@pocketpress/renderer"
import type { Mark, TextRun } from "@pocketpress/schema"

/**
 * The inside of a paragraph, heading, quote or list item: bold, italic, code and links, by CommonMark's
 * rules. Whatever a post can't hold stays in the text exactly as it was written, and is noted.
 *
 * The file may be hostile, so every step is linear (or bounded) in its length: no recursion, no
 * regular expression that can backtrack over more than one line's worth.
 */

export interface Context {
  /** Addresses given elsewhere in the file: `[name]: https://…`. */
  readonly defs: ReadonlyMap<string, string>
  readonly usedDefs: Set<string>
  /** What was kept as text, e.g. "tables". */
  readonly kept: Set<string>
  /** Links that only made sense on the old site. */
  readonly oldLinks: Set<string>
  /** Every web link, to spot ones between imported posts. */
  readonly links: Set<string>
  /** Whether a link's or picture's title was left out. */
  titles: boolean
}

const MAX_HREF = 2000

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: "\u00a0", mdash: "—", ndash: "–", hellip: "…",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", laquo: "«", raquo: "»", copy: "©", reg: "®", trade: "™", middot: "·", bull: "•", deg: "°", times: "×", euro: "€", pound: "£"
}
const ENTITY = /&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]{2,8}));/iy
const entityAt = (s: string, at: number): { text: string; end: number } | null => {
  ENTITY.lastIndex = at
  const m = ENTITY.exec(s)
  if (!m) return null
  const code = m[1] ? parseInt(m[1], 10) : m[2] ? parseInt(m[2], 16) : -1
  const text = m[3] ? (Object.hasOwn(NAMED, m[3]) ? NAMED[m[3]] : undefined)
    : code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? "\ufffd" : String.fromCodePoint(code)
  return text === undefined ? null : { text, end: ENTITY.lastIndex }
}

const PUNCT = /[!-/:-@[-`{-~]/
/** Backslashes and entities taken out, as in an address or a picture's description. */
export const unescape = (s: string): string => {
  let out = ""
  for (let i = 0; i < s.length; i++) {
    const entity = s[i] === "&" ? entityAt(s, i) : null
    if (entity) {
      out += entity.text
      i = entity.end - 1
    } else out += s[i] === "\\" && PUNCT.test(s[i + 1] ?? "") ? s[++i] : s[i]
  }
  return out
}

const TARGET = /^\(\s*(?:<([^<>\n]*)>|((?:\\.|[^\s()\\]|\((?:\\.|[^\s()\\])*\))*))(?:\s+(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|\(((?:\\.|[^()\\])*)\)))?\s*\)/
/** The `(address "title")` after a link's or picture's name. */
export const targetAt = (s: string, at: number): { href: string; title: string; end: number } | null => {
  const m = s[at] === "(" ? TARGET.exec(s.slice(at, at + 2 * MAX_HREF)) : null
  return m ? { href: unescape(m[1] ?? m[2] ?? "").replace(/\s/g, encodeURIComponent), title: unescape(m[3] ?? m[4] ?? m[5] ?? "").trim(), end: at + m[0].length } : null
}

/** An address the app would show as a link just as it is, or null. `post.md` isn't one: it needs the old site. */
const linkable = (href: string): string | null => (href && href.length <= MAX_HREF && safeHref(href) === href ? href : null)

export const defKey = (name: string): string => name.trim().replace(/\s+/g, " ").toLowerCase()

const TAG = /<(\/?)(?:(strong|b|em|i|code|a)|a\s+href="([^"<>]*)")\s*>/iy
const BREAK = /<br\s*\/?>/iy
const AUTOLINK = /<(?:((?:https?:\/\/|mailto:)[^\s<>]+)|([^\s<>@]+@[^\s<>@]+\.[^\s<>@]+))>/iy
const OTHER_TAG = /<(?:\/?[a-z][^<>]*|[!?][^<>]*)>/iy
const at = (re: RegExp, s: string, i: number) => {
  re.lastIndex = i
  return re.exec(s)
}

type Style = "bold" | "italic" | "code" | "link"
const STYLE: Record<string, Style> = { strong: "bold", b: "bold", em: "italic", i: "italic", code: "code", a: "link" }

/** `from` (included) to `to` (not), counted in pieces. */
interface Range {
  readonly style: Style
  readonly href?: string
  readonly from: number
  readonly to: number
}
interface Stars {
  readonly at: number
  readonly ch: string
  readonly length: number
  left: number
  readonly opens: boolean
  readonly closes: boolean
}

const isSpace = (c: string) => c === "" || /\s/u.test(c)
const isPunct = (c: string) => /[\p{P}\p{S}]/u.test(c)

/** `lineBreak` is what a hard line break becomes: a list item is one line, so there it is a space. */
export const inline = (source: string, ctx: Context, lineBreak = "\n"): Array<TextRun> => {
  const src = source.trim()
  const pieces: Array<string> = []
  const ranges: Array<Range> = []
  const stars: Array<Stars> = []
  const brackets: Array<{ readonly piece: number; readonly pos: number; readonly image: boolean; readonly stars: number; dead: boolean }> = []
  const tags: Record<Style, Array<{ readonly piece: number; readonly href?: string }>> = { bold: [], italic: [], code: [], link: [] }

  /** Where the last run of that many backticks is, so a missing end is never searched for. */
  const lastTicks = new Map<number, number>()
  for (const m of src.matchAll(/`+/g)) lastTicks.set(m[0].length, m.index)

  /** Pair up the `*` and `_` seen since `from`. */
  const emphasise = (from: number) => {
    const openers: Array<Stars> = []
    /** Below these there is no opener for that kind of closer: don't look again. */
    const floor = new Map<string, number>()
    for (const c of stars.slice(from)) {
      const key = `${c.ch}${c.opens}${c.length % 3}`
      while (c.closes && c.left > 0) {
        let k = openers.length - 1
        const low = floor.get(key) ?? 0
        const fits = (o: Stars) => o.ch === c.ch && !((o.closes || c.opens) && (o.length + c.length) % 3 === 0 && c.length % 3 !== 0)
        while (k >= low && !fits(openers[k]!)) k--
        const o = k >= low ? openers[k] : undefined
        if (!o) {
          floor.set(key, openers.length)
          break
        }
        const strong = o.left >= 2 && c.left >= 2
        o.left -= strong ? 2 : 1
        c.left -= strong ? 2 : 1
        ranges.push({ style: strong ? "bold" : "italic", from: o.at + 1, to: c.at })
        openers.length = o.left > 0 ? k + 1 : k
        for (const [f, n] of floor) if (n > openers.length) floor.set(f, openers.length)
      }
      if (c.opens && c.left > 0) openers.push(c)
    }
    for (const s of stars.slice(from)) pieces[s.at] = s.ch.repeat(s.left)
    stars.length = from
  }

  const special = /[\\`*_[\]!<&\n]/g
  let i = 0
  while (i < src.length) {
    special.lastIndex = i
    const next = special.exec(src)?.index ?? src.length
    if (next > i) pieces.push(src.slice(i, next))
    i = next
    if (i >= src.length) break
    const c = src[i]!

    if (c === "\n" || (c === "\\" && src[i + 1] === "\n")) {
      const last = pieces.at(-1) ?? ""
      if (c === "\n") {
        const code = ranges.at(-1)?.style === "code" && ranges.at(-1)?.to === pieces.length
        if (pieces.length > 0 && !code) pieces[pieces.length - 1] = last.trimEnd()
        pieces.push(!code && last.endsWith("  ") ? lineBreak : " ")
        i++
      } else {
        pieces.push(lineBreak)
        i += 2
      }
      while (src[i] === " " || src[i] === "\t") i++
    } else if (c === "\\") {
      const escaped = PUNCT.test(src[i + 1] ?? "")
      pieces.push(escaped ? src[i + 1]! : c)
      i += escaped ? 2 : 1
    } else if (c === "&") {
      const entity = entityAt(src, i)
      pieces.push(entity?.text ?? c)
      i = entity?.end ?? i + 1
    } else if (c === "`") {
      let n = 1
      while (src[i + n] === "`") n++
      let end = -1
      if ((lastTicks.get(n) ?? -1) > i) {
        const ticks = /`+/g
        ticks.lastIndex = i + n
        for (let m = ticks.exec(src); m; m = ticks.exec(src)) if (m[0].length === n) { end = m.index; break }
      }
      if (end < 0) {
        pieces.push(src.slice(i, i + n))
        i += n
      } else {
        const code = src.slice(i + n, end).replace(/\n/g, " ")
        pieces.push(code.startsWith(" ") && code.endsWith(" ") && code.trim() ? code.slice(1, -1) : code)
        ranges.push({ style: "code", from: pieces.length - 1, to: pieces.length })
        i = end + n
      }
    } else if (c === "*" || c === "_") {
      let n = 1
      while (src[i + n] === c) n++
      const before = Array.from(src.slice(Math.max(0, i - 2), i)).at(-1) ?? ""
      const after = String.fromCodePoint(src.codePointAt(i + n) ?? 32)
      const left = !isSpace(after) && (!isPunct(after) || isSpace(before) || isPunct(before))
      const right = !isSpace(before) && (!isPunct(before) || isSpace(after) || isPunct(after))
      const word = c === "_"
      pieces.push(src.slice(i, i + n))
      stars.push({
        at: pieces.length - 1, ch: c, length: n, left: n,
        opens: left && (!word || !right || isPunct(before)), closes: right && (!word || !left || isPunct(after))
      })
      i += n
    } else if (c === "[" || (c === "!" && src[i + 1] === "[")) {
      const image = c === "!"
      if (src[i + 1] === "^" && /^\[\^[^\]\s]+\]/.test(src.slice(i, i + 100))) ctx.kept.add("footnotes")
      brackets.push({ piece: pieces.length, pos: i, image, stars: stars.length, dead: false })
      pieces.push(image ? "![" : "[")
      i += image ? 2 : 1
    } else if (c === "]") {
      const open = brackets.pop()
      let href: string | undefined
      let end = i + 1
      let byName = false
      if (open && !open.dead) {
        const target = targetAt(src, i + 1)
        if (target) {
          href = target.href
          end = target.end
          if (target.title && !open.image) ctx.titles = true
        } else {
          const label = /^\[((?:\\.|[^\\[\]])*)\]/.exec(src.slice(i + 1, i + 1000))
          const name = defKey(label?.[1] || src.slice(open.pos + (open.image ? 2 : 1), Math.min(i, open.pos + 1000)))
          href = ctx.defs.get(name)
          if (href !== undefined) {
            ctx.usedDefs.add(name)
            byName = true
            if (label) end += label[0].length
          }
        }
      }
      if (!open || href === undefined) pieces.push("]")
      else if (open.image) {
        // A picture inside a line of text: kept as it was written.
        ctx.kept.add("pictures inside text")
        pieces.length = open.piece
        while ((ranges.at(-1)?.to ?? 0) > pieces.length) ranges.pop()
        stars.length = open.stars
        for (const list of Object.values(tags)) while ((list.at(-1)?.piece ?? -1) >= pieces.length) list.pop()
        pieces.push(src.slice(open.pos, end), byName ? ` (${href})` : "")
      } else if (linkable(href)) {
        if (/^[/#]/.test(href)) ctx.oldLinks.add(href)
        else ctx.links.add(href)
        emphasise(open.stars)
        ranges.push({ style: "link", href, from: open.piece + 1, to: pieces.length })
        pieces[open.piece] = ""
        // A link can't hold another one.
        for (let k = brackets.length - 1; k >= 0 && !brackets[k]!.dead; k--) if (!brackets[k]!.image) brackets[k]!.dead = true
      } else {
        // No address the app would follow: the words and the address both stay, as text.
        ctx.kept.add("links without a full web address")
        ctx.oldLinks.add(href.slice(0, 200))
        pieces.push(src.slice(i, end), byName ? ` (${href})` : "")
      }
      i = end
    } else if (c === "<") {
      const auto = at(AUTOLINK, src, i)
      const known = auto ? null : at(TAG, src, i)
      const address = auto ? auto[1] ?? `mailto:${auto[2]}` : ""
      if (auto && linkable(address)) {
        pieces.push(auto[1] ?? auto[2]!)
        ranges.push({ style: "link", href: address, from: pieces.length - 1, to: pieces.length })
        ctx.links.add(address)
        i += auto[0].length
      } else if (at(BREAK, src, i)) {
        pieces.push(lineBreak)
        i = BREAK.lastIndex
        while (src[i] === " ") i++
      } else {
        const style = known ? STYLE[(known[2] ?? "a").toLowerCase()]! : undefined
        const href = known?.[3] === undefined ? undefined : linkable(unescape(known[3]))
        if (known && style && !known[1] && (style === "link" ? href : known[3] === undefined)) {
          tags[style].push({ piece: pieces.length, ...(href ? { href } : {}) })
          pieces.push(known[0])
          i += known[0].length
        } else {
          const open = known?.[1] && style ? tags[style].pop() : undefined
          const tag = known ?? at(OTHER_TAG, src, i)
          if (open && known && style) {
            pieces[open.piece] = ""
            ranges.push({ style, from: open.piece + 1, to: pieces.length, ...(open.href ? { href: open.href } : {}) })
            if (open.href) (/^[/#]/.test(open.href) ? ctx.oldLinks : ctx.links).add(open.href)
          } else {
            if (tag) ctx.kept.add("HTML")
            pieces.push(tag?.[0] ?? c)
          }
          i += tag?.[0].length ?? 1
        }
      }
    } else {
      pieces.push(c)
      i++
    }
  }
  emphasise(0)
  if (Object.values(tags).some((list) => list.length > 0)) ctx.kept.add("HTML")
  if (pieces.some((p) => p.includes("~~"))) ctx.kept.add("crossed-out words")

  // Walk the pieces once, with how many ranges of each style are open.
  const step: Record<Style, Array<number>> = { bold: [], italic: [], code: [], link: [] }
  const hrefAt = new Map<number, string>()
  for (const { style, from, to, href } of ranges) {
    if (from >= to) continue
    step[style][from] = (step[style][from] ?? 0) + 1
    step[style][to] = (step[style][to] ?? 0) - 1
    if (href) hrefAt.set(from, href)
  }
  const depth: Record<Style, number> = { bold: 0, italic: 0, code: 0, link: 0 }
  let href = ""
  const runs: Array<{ text: string; marks: Array<Mark>; key: string }> = []
  pieces.forEach((text, k) => {
    for (const style of ["bold", "italic", "code", "link"] as const) depth[style] += step[style][k] ?? 0
    href = hrefAt.get(k) ?? href
    if (!text) return
    // The order the editor keeps marks in, so opening a post doesn't count as an edit.
    const marks: Array<Mark> = []
    if (depth.link > 0) marks.push({ type: "link", href })
    if (depth.bold > 0) marks.push({ type: "bold" })
    if (depth.italic > 0) marks.push({ type: "italic" })
    if (depth.code > 0) marks.push({ type: "code" })
    const key = marks.map((m) => (m.type === "link" ? m.href : m.type)).join(" ")
    const last = runs.at(-1)
    if (last && last.key === key) last.text += text
    else runs.push({ text, marks, key })
  })
  return runs.map(({ text, marks }) => (marks.length > 0 ? { text, marks } : { text }))
}
