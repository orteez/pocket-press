import { activeVariant, plainText, type Block } from "@pocketpress/schema"
import type { PostRecord } from "./local/store.ts"

const textOf = (b: Block) => plainText(activeVariant(b).content).trim()

/** Words in the text the writer has chosen (the active version of each block). */
export const wordsIn = (blocks: ReadonlyArray<Block>): number =>
  blocks.reduce((n, b) => (b.type === "divider" || b.type === "image" ? n : n + textOf(b).split(/\s+/).filter(Boolean).length), 0)

/** "1 word", "2,340 words". */
export const wordsLabel = (n: number): string => `${n.toLocaleString()} ${n === 1 ? "word" : "words"}`

/** One post as Markdown, using the active version of each block. */
export const markdownOf = (r: Pick<PostRecord, "title" | "tags" | "blocks">): string => {
  const out: Array<string> = [`# ${r.title || "Untitled"}`]
  if (r.tags && r.tags.length > 0) out.push(r.tags.map((t) => `#${t}`).join(" "))
  for (const b of r.blocks) {
    const t = textOf(b)
    if (b.type === "divider") out.push("---")
    else if (!t) continue
    else if (b.type === "heading") out.push(`## ${t}`)
    else if (b.type === "quote") out.push(t.split("\n").map((l) => `> ${l}`).join("\n"))
    else if (b.type === "list") out.push(t.split("\n").map((l) => `- ${l}`).join("\n"))
    else out.push(t)
  }
  return out.join("\n\n") + "\n"
}

/** Hand a file to the browser to save. */
export const download = (filename: string, type: string, content: string) => {
  const url = URL.createObjectURL(new Blob([content], { type }))
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** A copy of text onto the clipboard; false when the browser won't let us. */
export const copyText = async (text: string): Promise<boolean> => {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}
