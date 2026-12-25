import type { Block, BlockType } from "@pocketpress/schema"
import { describe, expect, it } from "vitest"
import { listExcerpt } from "../src/local/store.ts"

const block = (id: string, type: BlockType, text: string): Block => ({
  id, type, rev: 0, activeId: `${id}_v`,
  variants: [{ id: `${id}_v`, content: [{ text }], source: "human", createdAt: "2026-01-01T00:00:00.000Z" }]
})

describe("the excerpt in the posts list", () => {
  it("leaves headings out of the prose", () => {
    expect(listExcerpt([block("a", "heading", "A title"), block("b", "paragraph", "One."), block("c", "heading", "Part two"), block("d", "paragraph", "Two.")]))
      .toBe("One. Two.")
  })

  it("shows the headings when a post has nothing else", () => {
    expect(listExcerpt([block("a", "heading", "A title"), block("b", "paragraph", ""), block("c", "heading", "Part two")])).toBe("A title Part two")
  })
})
