// @vitest-environment happy-dom
import { Editor } from "@tiptap/core"
import { afterEach, describe, expect, it } from "vitest"
import type { Block, Variant } from "@pocketpress/schema"
import { blocksToDoc, classify, commitStep, docToBlocks, findAlt, pocketPressExtensions } from "../src/index.ts"

const t = "2026-01-01T00:00:00.000Z"
const v = (id: string, text: string, source: "human" | "ai" = "human"): Variant => ({ id, content: [{ text }], source, createdAt: t })
const blocks: Array<Block> = [
  { id: "b1", type: "heading", attrs: { level: 2 }, variants: [v("h1", "Title")], activeId: "h1", rev: 0 },
  { id: "b2", type: "paragraph", variants: [v("p1", "First"), v("p2", "Second", "ai"), v("p3", "Third")], activeId: "p1", rev: 4 },
  { id: "b3", type: "divider", variants: [{ id: "b3_v", content: [], source: "human", createdAt: new Date(0).toISOString() }], activeId: "b3_v", rev: 0 },
  {
    id: "b4", type: "paragraph", rev: 0, activeId: "a",
    variants: [{ id: "a", source: "human", createdAt: t, content: [
      { text: "It was " },
      { text: "quick", marks: [{ type: "alt", altId: "x1", options: ["fast", "quick", "swift"], activeIndex: 1 }] },
      { text: "." }
    ] }]
  }
]

let editor: Editor | null = null
const make = () => (editor = new Editor({ extensions: pocketPressExtensions(), content: blocksToDoc(blocks) }))
afterEach(() => editor?.destroy())

const posOf = (e: Editor, blockId: string) => {
  let found = -1
  e.state.doc.forEach((n, pos) => { if (n.attrs.blockId === blockId) found = pos })
  return found
}

describe("round trip", () => {
  it("blocks -> doc -> blocks is lossless", () => {
    const e = make()
    expect(docToBlocks(e.state.doc)).toEqual(blocks)
  })
})

describe("variant blocks", () => {
  it("cycles variants and keeps edits made to the previous one", () => {
    const e = make()
    const pos = posOf(e, "b2")
    e.commands.setTextSelection(pos + 6) // end of "First"
    e.commands.insertContent(" edited")
    expect(e.commands.cycleVariant(1, pos)).toBe(true)
    const b = docToBlocks(e.state.doc).find((x) => x.id === "b2")!
    expect(b.activeId).toBe("p2")
    expect(e.state.doc.nodeAt(posOf(e, "b2"))!.textContent).toBe("Second")
    expect(b.variants[0]!.content).toEqual([{ text: "First edited" }])
    e.commands.cycleVariant(-1, posOf(e, "b2"))
    expect(e.state.doc.nodeAt(posOf(e, "b2"))!.textContent).toBe("First edited")
  })

  it("bumps rev on user edits", () => {
    const e = make()
    const before = e.state.doc.nodeAt(posOf(e, "b2"))!.attrs.rev
    e.commands.setTextSelection(posOf(e, "b2") + 3)
    e.commands.insertContent("x")
    expect(e.state.doc.nodeAt(posOf(e, "b2"))!.attrs.rev).toBe(before + 1)
  })

  it("refuses a 6th variant and reports the limit", () => {
    let limited = -1
    editor = new Editor({
      extensions: pocketPressExtensions({ onVariantLimit: (p) => (limited = p) }),
      content: blocksToDoc(blocks)
    })
    const pos = posOf(editor, "b2")
    expect(editor.commands.addVariant({}, pos)).toBe(true)
    expect(editor.commands.addVariant({}, posOf(editor, "b2"))).toBe(true)
    expect(editor.commands.addVariant({}, posOf(editor, "b2"))).toBe(false)
    expect(limited).toBe(posOf(editor, "b2"))
    expect(editor.state.doc.nodeAt(posOf(editor, "b2"))!.attrs.variants).toHaveLength(5)
  })

  it("Enter makes a fresh block instead of cloning variants", () => {
    const e = make()
    e.commands.setTextSelection(posOf(e, "b2") + 6)
    e.commands.splitBlock()
    const out = docToBlocks(e.state.doc)
    expect(new Set(out.map((b) => b.id)).size).toBe(out.length)
    const fresh = out[2]!
    expect(fresh.variants).toHaveLength(1)
    expect(out[1]!.variants).toHaveLength(3)
  })
})

describe("alt mark", () => {
  it("chooses, adds and removes inline options", () => {
    const e = make()
    expect(findAlt(e.state.doc, "x1")!.options).toEqual(["fast", "quick", "swift"])
    e.commands.chooseAltOption("x1", 2)
    expect(e.state.doc.nodeAt(posOf(e, "b4"))!.textContent).toBe("It was swift.")
    e.commands.addAltOption("x1", "rapid")
    expect(e.state.doc.nodeAt(posOf(e, "b4"))!.textContent).toBe("It was rapid.")
    e.commands.removeAltOption("x1", 0)
    const info = findAlt(e.state.doc, "x1")!
    expect(info.options).toEqual(["quick", "swift", "rapid"])
    expect(info.activeIndex).toBe(2)
  })

  it("writes in-place edits back into the active option", () => {
    const e = make()
    const info = findAlt(e.state.doc, "x1")!
    e.commands.insertContentAt(info.from + 2, "i") // quick -> quiick
    const b4 = docToBlocks(e.state.doc).find((b) => b.id === "b4")!
    const alt = b4.variants[0]!.content.find((r) => r.marks?.some((m) => m.type === "alt"))!
    expect(alt.marks![0]).toMatchObject({ options: ["fast", "quiick", "swift"], activeIndex: 1 })
  })

  it("turns a selection into an alt span", () => {
    const e = make()
    const pos = posOf(e, "b2")
    e.commands.setTextSelection({ from: pos + 1, to: pos + 6 })
    expect(e.commands.setAlt(["Opening"])).toBe(true)
    const run = docToBlocks(e.state.doc).find((b) => b.id === "b2")!.variants[0]!.content[0]!
    expect(run.marks![0]).toMatchObject({ type: "alt", options: ["First", "Opening"], activeIndex: 0 })
  })
})

describe("swipe classification", () => {
  it("separates swipe, scroll and long-press", () => {
    expect(classify(4, 2, 50)).toBe("pending")
    expect(classify(-20, 4, 80)).toBe("swiping")
    expect(classify(8, 14, 80)).toBe("rejected")
    expect(classify(3, 2, 600)).toBe("rejected")
    expect(classify(15, 12, 80)).toBe("pending")
  })
  it("commits past the threshold or on a flick", () => {
    expect(commitStep(-120, 400, 0.1)).toBe(1)
    expect(commitStep(120, 400, 0.1)).toBe(-1)
    expect(commitStep(-40, 400, 0.1)).toBe(0)
    expect(commitStep(-40, 400, 0.9)).toBe(1)
  })
})
