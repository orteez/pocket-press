import { activeVariant, plainText, type Block } from "@pocketpress/schema"

const textOf = (b: Block) => plainText(activeVariant(b).content).trim()

/** Words in the text the writer has chosen (the active version of each block). */
export const wordsIn = (blocks: ReadonlyArray<Block>): number =>
  blocks.reduce((n, b) => (b.type === "divider" || b.type === "image" ? n : n + textOf(b).split(/\s+/).filter(Boolean).length), 0)

/** "1 word", "2,340 words". */
export const wordsLabel = (n: number): string => `${n.toLocaleString()} ${n === 1 ? "word" : "words"}`

/** Hand a file to the browser to save. */
export const download = (filename: string, type: string, content: BlobPart) => {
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
