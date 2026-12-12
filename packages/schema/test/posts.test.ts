import { describe, expect, it } from "vitest"
import { excerptOf, slugify, uniqueSlug, type Block } from "../src/index.ts"

const p = (id: string, text: string, type: Block["type"] = "paragraph"): Block => ({
  id, type, rev: 0, activeId: "v", variants: [{ id: "v", content: [{ text }], source: "human", createdAt: "" }]
})

describe("slugify", () => {
  it("makes URL-safe slugs", () => {
    expect(slugify("Hello, World!")).toBe("hello-world")
    expect(slugify("  Crème brûlée — à la maison  ")).toBe("creme-brulee-a-la-maison")
    expect(slugify("")).toBe("untitled")
    expect(slugify("!!!")).toBe("untitled")
    expect(slugify("a".repeat(80)).length).toBe(60)
  })
  it("never ends in a dash after truncation", () => {
    expect(slugify(`${"word ".repeat(11)}x`).endsWith("-")).toBe(false)
  })
})

describe("uniqueSlug", () => {
  it("adds the first free number", () => {
    expect(uniqueSlug("a", new Set())).toBe("a")
    expect(uniqueSlug("a", new Set(["a", "a-2"]))).toBe("a-3")
  })
})

describe("excerptOf", () => {
  it("joins active text, skipping dividers and empty blocks", () => {
    expect(excerptOf([p("1", "One."), p("2", "", "paragraph"), p("3", "", "divider"), p("4", "Two.")])).toBe("One. Two.")
  })
  it("cuts long text at a word boundary", () => {
    const e = excerptOf([p("1", "word ".repeat(60))], 40)
    expect(e.endsWith("…")).toBe(true)
    expect(e.length).toBeLessThanOrEqual(41)
    expect(e).not.toMatch(/wor…$/)
  })
})
