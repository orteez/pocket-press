import { placeFixes, type Fix, type Mark, type PlacedFix, type Range, type TextRun } from "@pocketpress/schema"

const fixed = (m: Mark) => m.type === "link" || m.type === "code"

/** Where the text holds a link or code. */
export const protectedRanges = (runs: ReadonlyArray<TextRun>): Array<Range> => {
  let at = 0
  return runs.flatMap((r) => {
    const from = at
    at += r.text.length
    return r.marks?.some(fixed) ? [{ from, to: at }] : []
  })
}

/** One change to the runs. Null when it crosses from one kind of formatting to another: not guessed at. */
const splice = (runs: ReadonlyArray<TextRun>, { from, to, insert }: PlacedFix["edit"]): Array<TextRun> | null => {
  let start = 0
  for (const [i, run] of runs.entries()) {
    const end = start + run.text.length
    const inside = from < to ? from >= start && to <= end : from > start && from < end
    if (inside) {
      const text = run.text.slice(0, from - start) + insert + run.text.slice(to - start)
      // A tapped phrase keeps its other choices; the one in use is the corrected text.
      const alt = run.marks?.find((m) => m.type === "alt")
      if (alt && runs.filter((r) => r.marks?.some((m) => m.type === "alt" && m.altId === alt.altId)).length > 1) return null
      const marks = run.marks?.map((m) => (m.type === "alt" ? { ...m, options: m.options.map((o, n) => (n === m.activeIndex ? text : o)) } : m))
      return runs.map((r, n) => (n === i ? { text, ...(marks ? { marks } : {}) } : r)).filter((r) => r.text !== "")
    }
    // Added where two runs meet (a comma after a link): bold and italic carry on, a link doesn't grow.
    if (from === to && (from === end || (from === 0 && i === 0))) {
      const marks = run.marks?.filter((m) => m.type === "bold" || m.type === "italic") ?? []
      const added: TextRun = marks.length > 0 ? { text: insert, marks } : { text: insert }
      return from === 0 ? [added, ...runs] : [...runs.slice(0, i + 1), added, ...runs.slice(i + 1)]
    }
    start = end
  }
  return null
}

/**
 * The fixes that fit this text, and the runs with them made. Formatting, links and alternatives
 * stay where they were.
 */
export const applyFixes = (runs: ReadonlyArray<TextRun>, fixes: ReadonlyArray<Fix>): { content: Array<TextRun>; placed: Array<PlacedFix> } => {
  let content = [...runs]
  const placed: Array<PlacedFix> = []
  // Last first, so the places before it don't move.
  for (const p of placeFixes(runs.map((r) => r.text).join(""), fixes, protectedRanges(runs)).reverse()) {
    const next = splice(content, p.edit)
    if (next) {
      content = next
      placed.unshift(p)
    }
  }
  return { content, placed }
}
