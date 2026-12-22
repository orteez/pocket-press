import type { TextRun } from "@pocketpress/schema"
import { describe, expect, it } from "vitest"
import { carryFormatting, formattedWords } from "../src/carryFormatting.ts"

const link = { type: "link", href: "https://lisbon.example" } as const
const bold = { type: "bold" } as const
const runs: Array<TextRun> = [{ text: "We read " }, { text: "the guide", marks: [link] }, { text: " and " }, { text: "left ", marks: [bold] }, { text: "at once." }]

describe("formatting on a suggestion", () => {
  it("lists the words that carry it", () => {
    expect(formattedWords(runs)).toEqual(["the guide", "left"])
  })

  it("puts links and bold back on the same words, wherever they moved", () => {
    expect(carryFormatting(runs, "We left as soon as we read the guide.")).toEqual({
      content: [{ text: "We " }, { text: "left", marks: [bold] }, { text: " as soon as we read " }, { text: "the guide", marks: [link] }, { text: "." }],
      lost: []
    })
  })

  it("says what was lost when the words are gone, and doesn't guess between two places", () => {
    expect(carryFormatting(runs, "We read it. He left; she left.")).toEqual({ content: [{ text: "We read it. He left; she left." }], lost: ["the guide", "left"] })
  })

  it("never formats part of a longer word", () => {
    expect(carryFormatting([{ text: "art", marks: [bold] }], "The party started.").lost).toEqual(["art"])
  })
})
