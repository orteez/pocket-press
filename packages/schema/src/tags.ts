import { Schema } from "effect"

/** A post carries at most this many tags. Tags are for finding posts, not for decoration. */
export const MAX_TAGS = 10
export const MAX_TAG_LENGTH = 32

/**
 * The URL form of a tag: lowercase letters and digits from any script, joined by dashes.
 * "Slow Mornings" and "slow-mornings" are the same tag.
 */
export const tagSlug = (tag: string): string =>
  tag
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")

/**
 * A tag as the writer typed it, tidied: no leading `#`, single spaces, lowercase, at most
 * MAX_TAG_LENGTH characters. Empty when nothing usable is left.
 */
export const normalizeTag = (raw: string): string => {
  const tag = raw.normalize("NFKC").replace(/^[#\s]+/, "").replace(/\s+/g, " ").trim().toLowerCase()
  const cut = [...tag].slice(0, MAX_TAG_LENGTH).join("").trim()
  return tagSlug(cut) ? cut : ""
}

/** Tidy a list of tags: drop empty ones and ones with the same slug as an earlier one, keep the first MAX_TAGS. */
export const normalizeTags = (raw: ReadonlyArray<string>): Array<string> => {
  const seen = new Set<string>()
  const out: Array<string> = []
  for (const r of raw) {
    const tag = normalizeTag(r)
    const slug = tagSlug(tag)
    if (!tag || seen.has(slug)) continue
    seen.add(slug)
    out.push(tag)
    if (out.length === MAX_TAGS) break
  }
  return out
}

export const sameTags = (a: ReadonlyArray<string> | undefined, b: ReadonlyArray<string> | undefined): boolean => {
  const x = a ?? []
  const y = b ?? []
  return x.length === y.length && x.every((t, i) => t === y[i])
}

export const Tag = Schema.String.check(Schema.isMaxLength(MAX_TAG_LENGTH * 4))
export const Tags = Schema.Array(Tag).check(Schema.isMaxLength(MAX_TAGS * 4))
