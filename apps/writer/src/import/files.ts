import { newId } from "@pocketpress/editor/ids"
import { MAX_ACCOUNT_BYTES, MAX_POST_BLOCKS, MAX_POST_BYTES, MAX_POSTS_PER_ACCOUNT, slugify } from "@pocketpress/schema"
import { isQuotaError } from "../local/resilience.ts"
import { emptyParagraph, neverSynced, type LocalStore, type PostRecord } from "../local/store.ts"
import { parsePost, type Imported, type OwnFile } from "./markdown.ts"
import { ImportProblem, looksLikeZip, openZip } from "./unzip.ts"

/** One Markdown file. A novel is about 1 MB. */
export const MAX_FILE_BYTES = 2 * 1024 * 1024
/** All the Markdown in one import, unpacked. */
export const MAX_IMPORT_BYTES = MAX_ACCOUNT_BYTES
const MAX_MANIFEST_BYTES = 4 * 1024 * 1024

export interface Report {
  /** New drafts, as the files were read. */
  readonly posts: ReadonlyArray<{ readonly postId: string; readonly title: string; readonly notes: ReadonlyArray<string> }>
  /** Titles of posts in our own export that are still on this device: left as they are. */
  readonly here: ReadonlyArray<string>
  readonly failed: ReadonlyArray<{ readonly name: string; readonly reason: string }>
  /** Files in a zip that aren't Markdown. */
  readonly others: number
}

interface Source {
  readonly name: string
  readonly size: number
  readonly read: () => Promise<Uint8Array>
  readonly own?: OwnFile & { readonly archived: boolean }
  /** When it was last changed, as far as anyone knows: only used to put posts in order. */
  readonly changed: number
}

interface OwnEntry { postId: string; title: string; tags: Array<string>; archived: boolean; updatedAt: string; markdown?: string; data?: string }

const baseName = (path: string) => path.split(/[/\\]/).at(-1)!
const isMarkdown = (name: string) => /\.(md|markdown)$/i.test(name)
/** macOS adds a hidden twin of every file to its zips. */
const isHidden = (path: string) => baseName(path).startsWith(".") || /(^|\/)__MACOSX\//.test(path)

/** The posts listed in our own export's manifest, or null when this isn't one. */
const ownEntries = (json: string): Array<OwnEntry> | null => {
  try {
    const m = JSON.parse(json) as { format?: unknown; version?: unknown; posts?: unknown } | null
    if (m?.format !== "pocketpress-export" || m.version !== 1 || !Array.isArray(m.posts)) return null
    return (m.posts as ReadonlyArray<Partial<Record<keyof OwnEntry, unknown>> | null>).flatMap((p) =>
      p && typeof p.postId === "string" && typeof p.title === "string"
        ? [{
          postId: p.postId, title: p.title, archived: p.archived === true, updatedAt: String(p.updatedAt),
          tags: Array.isArray(p.tags) ? p.tags.filter((t) => typeof t === "string") : [],
          ...(typeof p.markdown === "string" ? { markdown: p.markdown } : {}), ...(typeof p.data === "string" ? { data: p.data } : {})
        }] : [])
  } catch {
    return null
  }
}

/** UTF-8, or UTF-16 with its mark. Anything else is read as Windows text, which never fails, and noted. */
const decode = (bytes: Uint8Array): { text: string; guessed: boolean } => {
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : null
  if (utf16) return { text: new TextDecoder(utf16).decode(bytes), guessed: false }
  if (bytes.includes(0)) throw new ImportProblem("It isn't a text file.")
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), guessed: false }
  } catch {
    return { text: new TextDecoder("windows-1252").decode(bytes), guessed: true }
  }
}

/** `2020-01-31-my-first-post.md`, as many blogs name them: "my first post". */
const titleFromName = (name: string) => baseName(name).replace(/\.\w+$/, "").replace(/^\d{4}-\d\d-\d\d-(?=.)/, "").replace(/[-_]+/g, " ").trim()

const sizeOf = (blocks: PostRecord["blocks"]) => JSON.stringify(blocks).length
const count = (n: number) => n.toLocaleString("en")

/**
 * Read the files and add their posts to this device as drafts, all together or not at all. Existing posts
 * are never touched. The sync engine then sends the new ones like any other post. Throws ImportProblem
 * when nothing could be imported.
 */
export const importFiles = async (
  store: LocalStore,
  files: ReadonlyArray<File>,
  onProgress: (done: number, total: number) => void = () => {}
): Promise<Report> => {
  const failed: Array<{ name: string; reason: string }> = []
  const here: Array<string> = []
  const sources: Array<Source> = []
  let others = 0

  const existing = (await store.all()).filter((r) => !r.deleted)
  const known = new Set(existing.map((r) => r.postId))
  const seen = new Set<string>()

  for (const file of files) {
    try {
      if (!(await looksLikeZip(file))) {
        if (isMarkdown(file.name)) sources.push({ name: file.name, size: file.size, changed: file.lastModified, read: async () => new Uint8Array(await file.arrayBuffer()) })
        else failed.push({ name: file.name, reason: "It isn't a Markdown file (.md) or a zip." })
        continue
      }
      const entries = (await openZip(file)).filter((e) => !isHidden(e.name))
      const manifest = entries.filter((e) => baseName(e.name) === "manifest.json").sort((a, b) => a.name.length - b.name.length)[0]
      const listed = manifest && manifest.size <= MAX_MANIFEST_BYTES ? ownEntries(decode(await manifest.read()).text) : null
      const folder = manifest?.name.slice(0, -"manifest.json".length) ?? ""
      const own = new Map<string, OwnEntry>()
      for (const p of listed ?? []) {
        if (p.markdown) own.set(folder + p.markdown, p)
        // The export couldn't lay this one out, so there is no Markdown to read back.
        else if (known.has(p.postId)) here.push(p.title || "Untitled")
        else failed.push({ name: p.title || "Untitled", reason: `It was damaged when it was exported. What was left of it is in ${p.data ?? "the zip"}.` })
      }
      const found = entries.filter((e) => isMarkdown(e.name))
      if (!listed) others += entries.length - found.length
      if (found.length === 0 && !listed) failed.push({ name: file.name, reason: "There are no Markdown files (.md) in it." })
      for (const e of found) {
        const p = own.get(e.name)
        if (p) {
          // The same export chosen twice counts once.
          if (seen.has(p.postId)) continue
          seen.add(p.postId)
          if (known.has(p.postId)) {
            here.push(p.title || "Untitled")
            continue
          }
        }
        sources.push({ name: e.name, size: e.size, read: e.read, changed: (p && Date.parse(p.updatedAt)) || file.lastModified, ...(p ? { own: p } : {}) })
      }
    } catch (error) {
      failed.push({ name: file.name, reason: error instanceof ImportProblem ? error.message : "It couldn't be opened. Choose it again." })
    }
  }

  // Whether it fits is settled before anything is read or added.
  const full = (what: string) => new ImportProblem(`${what} Nothing was imported.`)
  if (existing.length + sources.length > MAX_POSTS_PER_ACCOUNT) {
    throw full(`An account can hold ${count(MAX_POSTS_PER_ACCOUNT)} posts. You have ${count(existing.length)}, and this would add ${count(sources.length)}.`)
  }
  const small = sources.filter((s) => {
    if (s.size <= MAX_FILE_BYTES) return true
    failed.push({ name: s.name, reason: "It is over 2 MB, more than one post can hold. Split it into smaller files." })
    return false
  })
  if (small.reduce((n, s) => n + s.size, 0) > MAX_IMPORT_BYTES) throw full("That is over 64 MB of text, more than an account can hold.")

  const parsed: Array<{ post: Imported; source: Source; order: number }> = []
  let bytes = existing.reduce((n, r) => n + sizeOf(r.blocks), 0)
  let paused = Date.now()
  for (const [i, source] of small.entries()) {
    // Let the screen breathe: parsing hundreds of files in one go would freeze it.
    if (Date.now() - paused > 40) {
      onProgress(i, small.length)
      await new Promise((resolve) => setTimeout(resolve))
      paused = Date.now()
    }
    try {
      const { text, guessed } = decode(await source.read())
      if (!text.trim()) throw new ImportProblem("It is empty.")
      const post = parsePost(text, titleFromName(source.name), source.own)
      if (post.blocks.length > MAX_POST_BLOCKS) throw new ImportProblem(`It has ${count(post.blocks.length)} blocks, and a post can hold ${count(MAX_POST_BLOCKS)}. Split it into smaller files.`)
      const size = sizeOf(post.blocks)
      if (size > MAX_POST_BYTES) throw new ImportProblem("It is longer than one post can hold. Split it into smaller files.")
      bytes += size
      if (guessed) post.notes.push("The file wasn't saved as UTF-8, so check its accents and quotes.")
      parsed.push({ post, source, order: post.date ?? source.changed })
    } catch (error) {
      failed.push({ name: source.name, reason: error instanceof ImportProblem ? error.message : "It couldn't be read." })
    }
  }
  if (bytes > MAX_ACCOUNT_BYTES) throw full("That is more text than an account can hold (64 MB).")

  // Links from one imported post to another still go to the old site.
  if (parsed.length > 1) {
    const names = new Set(parsed.map((p) => slugify(titleFromName(p.source.name))))
    for (const { post } of parsed) {
      const old = [...post.links].filter((href) => {
        const last = /^https?:\/\/[^/?#]+\/(?:[^?#]*\/)?([^/?#]+?)(?:\.\w+)?\/?(?:[?#].*)?$/i.exec(href)?.[1]
        return last !== undefined && names.has(slugify(last))
      })
      if (old.length > 0) post.notes.push(`Links to other imported posts, at their old address: ${old.slice(0, 10).join(", ")}${old.length > 10 ? ` and ${old.length - 10} more` : ""}.`)
    }
  }

  // The list goes by when a post last changed, so the newest original comes out on top.
  parsed.sort((a, b) => a.order - b.order)
  const now = Date.now()
  const records = parsed.map(({ post, source }, i): PostRecord => ({
    postId: newId("p_"), title: post.title, tags: post.tags, archived: source.own?.archived ?? false,
    blocks: post.blocks.length > 0 ? post.blocks : [emptyParagraph()],
    updatedAt: new Date(now - (parsed.length - 1 - i)).toISOString(), synced: neverSynced
  }))
  try {
    // One transaction: a phone that dies halfway has all of them or none.
    if (records.length > 0) await store.put(records)
  } catch (error) {
    throw full(isQuotaError(error) ? "This device is out of storage." : "The posts couldn't be kept on this device.")
  }
  return { posts: records.map((r, i) => ({ postId: r.postId, title: r.title || "Untitled", notes: parsed[i]!.post.notes })), here, failed, others }
}
