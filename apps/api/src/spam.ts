import { NEW_ACCOUNT_DAYS, NEW_ACCOUNT_MAX_LINKS, resolveBlock, type PostDraft, PublishRefused, type ResolvedBlock, type TextRun } from "@pocketpress/schema"
import { safeHref } from "@pocketpress/renderer"

/**
 * Spam checks on what is about to go public (README §9). Pure functions of the text: the same
 * blocks the revision will hold, and links read the way the renderer and a browser read them.
 * Everything here is linear in the size of the post, because strangers choose the input.
 */

/** Up to this many links are never "too dense", however short the post. */
export const DENSITY_FREE_LINKS = 2
/** Past that, a new account needs at least this many words for each link. */
export const MIN_WORDS_PER_LINK = 20

/**
 * Nobody but an admin can publish these, or any subdomain of them: they exist to log a reader's
 * IP address when a link is opened. A starting list, to be grown from real reports.
 */
export const BLOCKED_DOMAINS: ReadonlySet<string> = new Set(["grabify.link", "iplogger.org", "iplogger.com", "2no.co", "yip.su"])

/** Link shorteners hide where a link goes. Fine for established accounts, not for new ones. */
export const SHORTENER_DOMAINS: ReadonlySet<string> = new Set([
  "bit.ly", "tinyurl.com", "goo.gl", "ow.ly", "is.gd", "buff.ly", "cutt.ly", "rb.gy", "shorturl.at", "rebrand.ly", "t.ly"
])

export const isNewAccount = (createdAt: string, now = Date.now()): boolean =>
  now - Date.parse(createdAt) < NEW_ACCOUNT_DAYS * 24 * 60 * 60_000

/**
 * The entry of `list` this host is, or is under ("a.b.example.com" is under "example.com").
 * Trailing dots and stray punctuation are ignored; by hand, because a regex anchored at the
 * end is quadratic on a long run of them.
 */
const listed = (host: string, list: ReadonlySet<string>): string | undefined => {
  let end = host.length
  while (end > 0 && (host[end - 1] === "." || host[end - 1] === "-")) end--
  const h = host.slice(0, end).toLowerCase()
  for (const d of list) if (h === d || h.endsWith(`.${d}`)) return d
  return undefined
}

/** A stand-in for "this blog" when the server doesn't know its own public address. */
const HERE = "here.invalid"

/** The domain a link leads to, or null when it stays on this site. */
const destination = (href: string, ownHost: string | undefined): string | null => {
  const safe = safeHref(href)
  if (safe === null) return null
  const url = URL.parse(safe, `https://${ownHost ?? HERE}/`)
  if (!url) return null
  if (url.protocol === "mailto:") {
    const to = url.pathname.split(",")[0]!
    return to.slice(to.lastIndexOf("@") + 1).toLowerCase()
  }
  return url.host === (ownHost ?? HERE).toLowerCase() ? null : url.hostname
}

/** Addresses typed out as text. They aren't clickable, but a reader can still be sent to them. */
const WRITTEN_URL = /(?:https?:\/\/|\bwww\.)[^\s<>"]+/gi

/** Every word-like token that could be a domain name, linked or not. */
const hostTokens = (text: string): Array<string> =>
  text.toLowerCase().split(/[^a-z0-9.-]+/).filter((t) => t.includes("."))

/** Words; scripts written without spaces count a character as a word, so they aren't "all links". */
const WORDS = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}]|[^\s\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}]+/gu

export interface Scan {
  /** Domains of every outbound link, one entry per link a reader would see. */
  readonly links: Array<string>
  /** All the text that goes public, for the domain lists. */
  readonly texts: Array<string>
  words: number
}

const hrefOf = (run: TextRun) => run.marks?.find((m) => m.type === "link")?.href

const scanRuns = (scan: Scan, runs: ReadonlyArray<TextRun>, perLine: boolean, ownHost: string | undefined) => {
  // Neighbouring runs of one link (part of it bold, say) are one link; neighbouring plain runs
  // are one piece of text, so formatting can't split a written address in two.
  const spans: Array<{ href: string | undefined; text: string }> = []
  for (const run of runs) {
    const href = hrefOf(run)
    const last = spans[spans.length - 1]
    if (last && last.href === href) last.text += run.text
    else spans.push({ href, text: run.text })
  }
  for (const span of spans) {
    if (span.href !== undefined) {
      const to = destination(span.href, ownHost)
      // In a list, a link that runs over several items is a link in each.
      const times = perLine ? Math.max(1, span.text.split("\n").filter((l) => l.trim()).length) : 1
      if (to !== null) for (let i = 0; i < times; i++) scan.links.push(to)
    } else {
      for (const written of span.text.match(WRITTEN_URL) ?? []) {
        const to = destination(written, ownHost)
        if (to !== null) scan.links.push(to)
      }
    }
  }
  const text = runs.map((r) => r.text).join("")
  scan.texts.push(text)
  scan.words += text.match(WORDS)?.length ?? 0
}

const scanBlock = (scan: Scan, block: ResolvedBlock, ownHost: string | undefined) => {
  if (block.type === "divider") return
  scanRuns(scan, block.content, block.type === "list", ownHost)
  if (block.type === "image") {
    const src = block.attrs?.["src"]
    const to = typeof src === "string" ? destination(src, ownHost) : null
    if (to !== null) scan.links.push(to)
    const alt = block.attrs?.["alt"]
    if (typeof alt === "string") scan.texts.push(alt)
  }
}

export const scanPost = (draft: PostDraft, ownHost: string | undefined): Scan => {
  const scan: Scan = { links: [], texts: [...draft.tags], words: 0 }
  scanRuns(scan, [{ text: draft.title }], false, ownHost)
  for (const block of draft.blocks) scanBlock(scan, resolveBlock(block), ownHost)
  return scan
}

/** A listed domain anywhere in what's published: as a link, or written out. */
const domainProblem = (scan: Scan, newAccount: boolean): PublishRefused | undefined => {
  const hosts = [...scan.links, ...scan.texts.flatMap(hostTokens)]
  for (const host of hosts) {
    // A token can start with punctuation ("-grabify.link"); exact and subdomain matches both need it gone.
    let start = 0
    while (host[start] === "." || host[start] === "-") start++
    const blocked = listed(host.slice(start), BLOCKED_DOMAINS)
    if (blocked) {
      return new PublishRefused({ reason: "blocked-domain", message: `We can't publish links or mentions of ${blocked}, because it's used to track or mislead readers. Remove it and try again.` })
    }
  }
  if (!newAccount) return undefined
  // Shorteners only as links: "I stopped using bit.ly" is a sentence, not a disguise.
  for (const host of scan.links) {
    const short = listed(host, SHORTENER_DOMAINS)
    if (short) {
      return new PublishRefused({ reason: "shortener", message: `New accounts can't publish shortened links (${short}). Link to the page itself instead.` })
    }
  }
  return undefined
}

/** Why this post can't go out as it is, or undefined. Admins are never asked. */
export const postProblem = (draft: PostDraft, o: { newAccount: boolean; ownHost: string | undefined }): PublishRefused | undefined => {
  const scan = scanPost(draft, o.ownHost)
  const domain = domainProblem(scan, o.newAccount)
  if (domain || !o.newAccount) return domain
  const links = scan.links.length
  if (links > NEW_ACCOUNT_MAX_LINKS) {
    return new PublishRefused({ reason: "too-many-links", message: `New accounts can link out ${NEW_ACCOUNT_MAX_LINKS} times in a post, and this one has ${links}. Remove some links and try again.` })
  }
  if (links > DENSITY_FREE_LINKS && scan.words < links * MIN_WORDS_PER_LINK) {
    return new PublishRefused({ reason: "link-density", message: "This post is mostly links. Write a bit more around them, or remove some, and try again." })
  }
  return undefined
}

/** The blog's or a series' title and description: plain text on public pages, so only the domain lists apply. */
export const textProblem = (texts: ReadonlyArray<string>, o: { newAccount: boolean; ownHost: string | undefined }): PublishRefused | undefined => {
  const scan: Scan = { links: [], texts: [], words: 0 }
  for (const text of texts) scanRuns(scan, [{ text }], false, o.ownHost)
  return domainProblem(scan, o.newAccount)
}
