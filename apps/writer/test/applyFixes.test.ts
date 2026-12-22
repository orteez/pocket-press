import type { TextRun } from "@pocketpress/schema"
import { describe, expect, it } from "vitest"
import { applyFixes, protectedRanges } from "../src/applyFixes.ts"

const fix = (find: string, replace: string) => ({ find, replace, why: "w" })
const link = { type: "link" as const, href: "https://example.com" }
const made = (runs: Array<TextRun>, ...fixes: Array<ReturnType<typeof fix>>) => applyFixes(runs, fixes).content

describe("making fixes to a block", () => {
  it("keeps formatting and links where they were", () => {
    const runs: Array<TextRun> = [{ text: "I saw " }, { text: "teh", marks: [{ type: "bold" }] }, { text: " cat in the " }, { text: "docs", marks: [link] }]
    expect(made(runs, fix("teh", "the"), fix("saw", "Saw"))).toEqual([
      { text: "I Saw " }, { text: "the", marks: [{ type: "bold" }] }, { text: " cat in the " }, { text: "docs", marks: [link] }
    ])
  })

  it("never changes a link or code, and doesn't stretch a link over an added full stop", () => {
    const runs: Array<TextRun> = [{ text: "See " }, { text: "teh docs", marks: [link] }]
    expect(protectedRanges(runs)).toEqual([{ from: 4, to: 12 }])
    expect(applyFixes(runs, [fix("teh", "the")]).placed).toEqual([])
    expect(made(runs, fix("docs", "docs."))).toEqual([{ text: "See " }, { text: "teh docs", marks: [link] }, { text: "." }])
  })

  it("corrects the choice in use of a tapped phrase and keeps the others", () => {
    const alt = { type: "alt" as const, altId: "a", options: ["teh best", "fine"], activeIndex: 0 }
    expect(made([{ text: "It's " }, { text: "teh best", marks: [alt] }, { text: "." }], fix("teh", "the"))).toEqual([
      { text: "It's " }, { text: "the best", marks: [{ ...alt, options: ["the best", "fine"] }] }, { text: "." }
    ])
  })

  it("skips a fix that runs from one kind of formatting into another", () => {
    const runs: Array<TextRun> = [{ text: "te" }, { text: "h end", marks: [{ type: "italic" }] }]
    const out = applyFixes(runs, [fix("teh", "the")])
    expect(out.placed).toEqual([])
    expect(out.content).toEqual(runs)
  })
})
