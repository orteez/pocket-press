import { Schema } from "effect"
import type { Block } from "./content.ts"
import { activeVariant, plainText } from "./variants.ts"

/** URL-safe slug from a title: lowercase ASCII words joined by dashes. */
export const slugify = (title: string): string =>
  title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "") || "untitled"

/** A slug not in `taken`: `slug`, then `slug-2`, `slug-3`, ... */
export const uniqueSlug = (slug: string, taken: ReadonlySet<string>): string => {
  if (!taken.has(slug)) return slug
  for (let i = 2; ; i++) if (!taken.has(`${slug}-${i}`)) return `${slug}-${i}`
}

/** The first words of a post's active text, for lists. */
export const excerptOf = (blocks: ReadonlyArray<Block>, max = 140): string => {
  let text = ""
  for (const b of blocks) {
    if (b.type === "divider") continue
    const t = plainText(activeVariant(b).content).trim()
    if (!t) continue
    text = text ? `${text} ${t}` : t
    if (text.length >= max) break
  }
  if (text.length <= max) return text
  const cut = text.slice(0, max)
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max - 20)).trimEnd()}…`
}

export class PostNotFound extends Schema.TaggedError<PostNotFound>()(
  "PostNotFound",
  { postId: Schema.String },
  { httpApiStatus: 404 }
) {}
