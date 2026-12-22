import { describe, expect, it } from "vitest"
import { MAX_FIXES, placeFixes } from "../src/fix.ts"

const passes = (text: string, find: string, replace: string) => placeFixes(text, [{ find, replace, why: "w" }]).length === 1

describe("the rules a fix must pass", () => {
  it.each([
    ["spelling", "I saw teh cat.", "teh cat", "the cat"],
    ["a missing apostrophe", "I dont know.", "dont", "don't"],
    ["a missing comma", "After lunch we left.", "After lunch we", "After lunch, we"],
    ["a capital", "we left. then it rained.", "then", "Then"],
    ["a missing word", "I went school.", "went school", "went to school"],
    ["a doubled word", "We saw the the sea.", "the the", "the"],
    ["a missing space after a full stop", "We got home.Then we ate.", "home.Then", "home. Then"],
    ["a comma after a year", "In 2019 we left.", "2019 we", "2019, we"],
    ["a full stop after a link", "Read example.com", "Read example.com", "Read example.com."],
    ["grammar next to a quotation", "He sayed \"no\" to me.", "sayed", "said"]
  ])("allows %s", (_, text, find, replace) => {
    expect(passes(text, find, replace)).toBe(true)
  })

  it.each([
    ["words that aren't there", "I saw the cat.", "teh", "the"],
    ["words that are there twice", "teh cat and teh dog", "teh", "the"],
    ["no change", "Fine.", "Fine.", "Fine."],
    ["a changed number", "It took 5 days.", "5 days", "6 days"],
    ["a changed number word", "We stayed two nights.", "two nights", "ten nights"],
    ["a changed separator in a number", "It cost 1,000 euros.", "1,000", "1.000"],
    ["a link", "Read exmaple.com today.", "exmaple.com", "example.com"],
    ["an address", "Write to jo@exmaple.com now.", "exmaple", "example"],
    ["a new link", "Read the guide.", "the guide", "guide.example.com"],
    ["inside a quotation", "She wrote “teh end” there.", "teh", "the"],
    ["an added quotation mark", "He said no.", "no.", "\"no.\""],
    ["more than a few words", "me and him was going there", "me and him was going", "he and I were going"],
    ["many words for one", "It was nice.", "nice", "a truly lovely time"],
    ["a new line", "bread milk", "bread milk", "bread\nmilk"],
    ["joined list items", "bread\nmilk", "bread\nmilk", "bread, milk"],
    ["a dropped not", "I did not go.", "did not go", "did go"],
    ["a dropped n't", "I didn't go.", "didn't", "did"]
  ])("refuses %s", (_, text, find, replace) => {
    expect(passes(text, find, replace)).toBe(false)
  })

  it("leaves protected ranges alone, but fixes what stands next to them", () => {
    const text = "Run teh comand now."
    const protect = [{ from: 8, to: 14 }]
    expect(placeFixes(text, [{ find: "comand", replace: "command", why: "w" }], protect)).toEqual([])
    expect(placeFixes(text, [{ find: "teh", replace: "the", why: "w" }], protect)).toHaveLength(1)
  })

  it("gives the whole words changed, in text order, one fix to a word, and no more than the cap", () => {
    const placed = placeFixes("I dont recieve it.", [
      { find: "recieve", replace: "receive", why: "b" },
      { find: "dont", replace: "don't", why: "a" },
      { find: "recieve it", replace: "Recieve it", why: "same word again" }
    ])
    expect(placed.map((p) => [p.from, p.to, p.words, p.fix.why])).toEqual([[2, 6, "don't", "a"], [7, 14, "receive", "b"]])
    const many = Array.from({ length: MAX_FIXES + 5 }, (_, i) => ({ find: `x${i}.`, replace: `y${i}.`, why: "w" }))
    expect(placeFixes(many.map((f) => f.find).join(" "), many)).toHaveLength(MAX_FIXES)
  })
})

describe("a long word with no spaces", () => {
  it("does not stall the server", () => {
    for (const unit of ["a", "a.", "a-"]) {
      const text = `teh ${unit.repeat(60_000 / unit.length)}`
      const started = Date.now()
      expect(placeFixes(text, [{ find: "teh", replace: "the", why: "Spelling" }])).toHaveLength(1)
      expect(Date.now() - started).toBeLessThan(1000)
    }
  })
})
