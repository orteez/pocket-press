import type { Mark, TextRun } from "@pocketpress/schema"

type Formatted = TextRun & { readonly marks: ReadonlyArray<Mark> }

const isFormatted = (r: TextRun): r is Formatted => (r.marks?.length ?? 0) > 0 && r.text.trim() !== ""

/** The words of a block that carry a link, code, bold, italic or an `alt`: reworded, they lose it. */
export const formattedWords = (runs: ReadonlyArray<TextRun>): Array<string> => runs.filter(isFormatted).map((r) => r.text.trim())

const isLetter = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}]/u.test(c)

/** Where `words` stands in `text` as whole words. */
const places = (text: string, words: string): Array<number> => {
  const found: Array<number> = []
  for (let at = text.indexOf(words); at >= 0; at = text.indexOf(words, at + 1)) {
    const end = at + words.length
    if (isLetter(words[0]) && isLetter(text[at - 1])) continue
    if (isLetter(words.at(-1)) && isLetter(text[end])) continue
    found.push(at)
  }
  return found
}

/**
 * Plain text from the AI with the writer's own links and formatting put back on the same words.
 * Where those words are gone, or stand in more than one place, nothing is guessed: they are
 * returned in `lost`, for the writer to see before keeping it.
 */
export const carryFormatting = (runs: ReadonlyArray<TextRun>, text: string): { content: Array<TextRun>; lost: Array<string> } => {
  const lost: Array<string> = []
  const spans: Array<{ from: number; to: number; marks: ReadonlyArray<Mark> }> = []
  for (const r of runs.filter(isFormatted)) {
    const words = r.text.trim()
    const [at, another] = places(text, words)
    const free = at !== undefined && another === undefined && spans.every((s) => at + words.length <= s.from || at >= s.to)
    if (free) spans.push({ from: at, to: at + words.length, marks: r.marks })
    else lost.push(words)
  }
  spans.sort((a, b) => a.from - b.from)
  const content: Array<TextRun> = []
  let done = 0
  for (const s of spans) {
    if (s.from > done) content.push({ text: text.slice(done, s.from) })
    content.push({ text: text.slice(s.from, s.to), marks: s.marks })
    done = s.to
  }
  if (done < text.length) content.push({ text: text.slice(done) })
  return { content, lost }
}
