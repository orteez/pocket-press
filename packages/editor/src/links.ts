/** Schemes a link may use. Everything else (javascript:, data:, …) is refused. */
const ALLOWED = new Set(["http:", "https:", "mailto:"])

export type LinkResult = { readonly href: string } | { readonly error: string }

/**
 * Turn what a writer typed into a link target: `example.com` becomes https, an email address
 * becomes mailto, and anything with another scheme is refused.
 */
export const normalizeHref = (raw: string): LinkResult => {
  const text = raw.trim()
  if (!text) return { error: "Type or paste a link." }
  if (/\s/.test(text)) return { error: "A link can't contain spaces." }
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(text)
  // "localhost:3000" and "example.com:8080/x" look like a scheme but are hosts.
  const looksLikeHostPort = scheme && /^[^:/]+:\d+(\/|$)/.test(text)
  let href: string
  if (scheme && !looksLikeHostPort) {
    if (!ALLOWED.has(`${scheme[1]!.toLowerCase()}:`)) return { error: "Only web and email links work." }
    href = text
  } else if (/^[^@/]+@[^@/]+\.[^@/]+$/.test(text)) {
    href = `mailto:${text}`
  } else {
    href = `https://${text}`
  }
  const url = URL.parse(href)
  if (!url) return { error: "That doesn't look like a link." }
  if (url.protocol !== "mailto:" && !url.hostname.includes(".") && url.hostname !== "localhost") return { error: "That doesn't look like a link." }
  return { href }
}
