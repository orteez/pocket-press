import { renderExportPage, themeCss, tweakedTheme } from "@pocketpress/renderer"
import { DEFAULT_THEME, resolveBlock, uniqueSlug, type ThemeId } from "@pocketpress/schema"
import type { Subscriber } from "@pocketpress/schema"
import { subscribersCsv } from "./csv.ts"
import type { PostRecord } from "../local/store.ts"
import type { BlogLook } from "./look.ts"
import { markdownOf } from "./markdown.ts"
import type { ZipFile } from "./zip.ts"

/** Names Windows won't give a file. */
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/

/**
 * A file name from a title, keeping letters of every script (a web slug would turn a Japanese
 * title into "untitled"). At most 60 characters, which fits any file system.
 */
export const fileStem = (title: string): string => {
  const words = title.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
  const stem = Array.from(words.replace(/^-+/, "")).slice(0, 60).join("").replace(/-+$/, "")
  return !stem ? "untitled" : RESERVED.test(stem) ? `${stem}-post` : stem
}

/**
 * The files of a full export (README §2.6): each post as Markdown and HTML with its chosen
 * versions, the blog's theme, the email list, and a manifest. Images don't exist yet.
 */
export const exportFiles = (records: ReadonlyArray<PostRecord>, look: BlogLook | undefined, at: Date, subscribers: ReadonlyArray<Subscriber> = []): Array<ZipFile> => {
  const posts = records.filter((r) => !r.deleted).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
  const blog = look?.blog ?? null
  const blogTheme: ThemeId = blog?.themeId ?? DEFAULT_THEME

  // A published post's file is named like its address; those names are taken first.
  const names = new Map<string, string>()
  const taken = new Set<string>()
  const published = (r: PostRecord) => look?.posts[r.postId]
  for (const r of [...posts.filter((r) => published(r)), ...posts.filter((r) => !published(r))]) {
    const name = uniqueSlug(published(r)?.slug ?? fileStem(String(r.title ?? "")), taken)
    taken.add(name)
    names.set(r.postId, name)
  }

  const files: Array<ZipFile> = []
  const entries = posts.map((r) => {
    const name = names.get(r.postId)!
    const live = published(r)
    const themeId = live?.themeId ?? blogTheme
    const entry = {
      postId: r.postId, title: r.title, tags: r.tags ?? [], archived: r.archived ?? false, updatedAt: r.updatedAt,
      publishedAt: live?.publishedAt ?? null, theme: themeId
    }
    try {
      const markdown = markdownOf(r)
      const html = renderExportPage({
        themeId,
        ...(blog ? { blogTitle: blog.title, tweaks: blog.tweaks } : {}),
        post: { title: r.title || "Untitled", tags: r.tags ?? [], blocks: r.blocks.map(resolveBlock), ...(live ? { publishedAt: live.publishedAt } : {}) }
      })
      const paths = { markdown: `posts/${name}.md`, html: `posts/${name}.html` }
      files.push({ name: paths.markdown, content: markdown }, { name: paths.html, content: html })
      return { ...entry, ...paths }
    } catch {
      // A damaged copy can't be laid out, but what's in it still belongs to the writer.
      const data = `posts/${name}.json`
      files.push({ name: data, content: JSON.stringify(r, null, 2) })
      return { ...entry, data }
    }
  })

  // With the blog's accent on it, as its pages have it; the colour the writer picked is in the manifest.
  const theme = tweakedTheme(blogTheme, blog?.tweaks)
  files.push(
    { name: "theme/theme.css", content: themeCss(blogTheme, blog?.tweaks) },
    { name: "theme/tokens.json", content: JSON.stringify({ ...theme, ...(blog?.tweaks ? { tweaks: blog.tweaks } : {}) }, null, 2) + "\n" }
  )
  if (subscribers.length > 0) files.push({ name: "subscribers.csv", content: subscribersCsv(subscribers) })
  const manifest = {
    format: "pocketpress-export",
    version: 1,
    exportedAt: at.toISOString(),
    blog,
    theme: { id: theme.id, css: "theme/theme.css", tokens: "theme/tokens.json" },
    ...(subscribers.length > 0 ? { subscribers: "subscribers.csv" } : {}),
    posts: entries
  }
  return [{ name: "manifest.json", content: JSON.stringify(manifest, null, 2) + "\n" }, ...files]
}
