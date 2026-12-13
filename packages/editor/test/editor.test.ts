// @vitest-environment happy-dom
import { Editor } from "@tiptap/core"
import { afterEach, describe, expect, it } from "vitest"
import type { Block, Variant } from "@pocketpress/schema"
import { blocksToDoc, classify, commitStep, docToBlocks, findAlt, normalizeHref, pocketPressExtensions } from "../src/index.ts"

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

/** Type text one character at a time, the way the keyboard does (so input rules run). */
const typeText = (e: Editor, text: string) => {
  for (const ch of text) {
    const { from, to } = e.state.selection
    const handled = e.view.someProp("handleTextInput", (f) => f(e.view, from, to, ch, () => e.state.tr))
    if (!handled) e.view.dispatch(e.state.tr.insertText(ch, from, to))
  }
}
const emptyDoc = (): Block[] => [{ id: "n1", type: "paragraph", variants: [v("nv", "")], activeId: "nv", rev: 0 }]
const typing = () => {
  const e = (editor = new Editor({ extensions: pocketPressExtensions(), content: blocksToDoc(emptyDoc()) }))
  e.commands.focus("end")
  return e
}

describe("typing shortcuts", () => {
  it("turns # and ## into a heading and ### into a smaller one", () => {
    for (const [md, level] of [["# ", 2], ["## ", 2], ["### ", 3]] as const) {
      editor?.destroy()
      const e = typing()
      typeText(e, `${md}Title`)
      expect(docToBlocks(e.state.doc)[0]).toMatchObject({ type: "heading", attrs: { level }, variants: [{ content: [{ text: "Title" }] }] })
    }
  })

  it("turns > into a quote, and only at the start of a plain paragraph", () => {
    const e = typing()
    typeText(e, "> Hello")
    expect(docToBlocks(e.state.doc)[0]).toMatchObject({ type: "quote", variants: [{ content: [{ text: "Hello" }] }] })
    editor?.destroy()
    const f = typing()
    typeText(f, "a > b")
    expect(docToBlocks(f.state.doc)[0]).toMatchObject({ type: "paragraph", variants: [{ content: [{ text: "a > b" }] }] })
  })

  it("makes curly quotes, em dashes and ellipses", () => {
    const e = typing()
    typeText(e, `She said "hi" -- it's fine...`)
    expect(docToBlocks(e.state.doc)[0]!.variants[0]!.content[0]!.text).toBe("She said “hi” — it’s fine…")
  })

  it("leaves other Typography rewrites off", () => {
    const e = typing()
    typeText(e, "1/2 (c) ->")
    expect(docToBlocks(e.state.doc)[0]!.variants[0]!.content[0]!.text).toBe("1/2 (c) ->")
  })

  it("keeps block ids and revs consistent after a shortcut", () => {
    const e = typing()
    typeText(e, "# Hi")
    const b = docToBlocks(e.state.doc)[0]!
    expect(b.id).toBe("n1")
    expect(b.rev).toBeGreaterThan(0)
  })
})

describe("normalizeHref", () => {
  it("adds https, turns emails into mailto, keeps web links", () => {
    expect(normalizeHref("example.com/post")).toEqual({ href: "https://example.com/post" })
    expect(normalizeHref(" https://a.co/x?y=1 ")).toEqual({ href: "https://a.co/x?y=1" })
    expect(normalizeHref("me@example.com")).toEqual({ href: "mailto:me@example.com" })
    expect(normalizeHref("example.com:8080/x")).toEqual({ href: "https://example.com:8080/x" })
  })
  it("refuses other schemes, spaces and nonsense", () => {
    for (const bad of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,x", "ftp://a.co", "a b.com", "", "word"]) {
      expect(normalizeHref(bad), bad).toHaveProperty("error")
    }
  })
})

describe("lists", () => {
  const listBlock = (text: string, ordered = false): Block => ({
    id: "l1", type: "list", ...(ordered ? { attrs: { ordered: true } } : {}), rev: 0, activeId: "lv",
    variants: [{ id: "lv", source: "human", createdAt: t, content: [{ text }] }]
  })
  const withList = (text: string, ordered = false) => {
    editor?.destroy()
    const e = (editor = new Editor({ extensions: pocketPressExtensions(), content: blocksToDoc([listBlock(text, ordered)]) }))
    return e
  }
  /** Run the shortcut keymap the way a key press does. */
  const press = (e: Editor, key: "Enter" | "Backspace") =>
    e.view.someProp("handleKeyDown", (f) => f(e.view, new KeyboardEvent("keydown", { key })))

  it("round-trips items separated by newlines, with their marks, and the numbered flag", () => {
    const b: Block = { ...listBlock("one\n", true), variants: [{ id: "lv", source: "human", createdAt: t, content: [
      { text: "one\n" }, { text: "two", marks: [{ type: "bold" }] }, { text: "\nthree" }
    ] }] }
    const e = (editor = new Editor({ extensions: pocketPressExtensions(), content: blocksToDoc([b]) }))
    expect(docToBlocks(e.state.doc)).toEqual([b])
  })

  it("Enter adds an item", () => {
    const e = withList("one")
    e.commands.focus("end")
    press(e, "Enter")
    e.view.dispatch(e.state.tr.insertText("two"))
    const out = docToBlocks(e.state.doc)
    expect(out).toHaveLength(1)
    expect(out[0]!.variants[0]!.content).toEqual([{ text: "one\ntwo" }])
  })

  it("Enter on an empty last item leaves the list for a new paragraph", () => {
    const e = withList("one\n")
    e.commands.focus("end")
    press(e, "Enter")
    const out = docToBlocks(e.state.doc)
    expect(out.map((b) => b.type)).toEqual(["list", "paragraph"])
    expect(out[0]!.variants[0]!.content).toEqual([{ text: "one" }])
    expect(out[1]!.variants[0]!.content).toEqual([])
  })

  it("Enter on a list with nothing in it turns it back into a paragraph", () => {
    const e = withList("")
    e.commands.focus("end")
    press(e, "Enter")
    expect(docToBlocks(e.state.doc).map((b) => b.type)).toEqual(["paragraph"])
  })

  it("Backspace at the start turns the list into a paragraph and keeps the text", () => {
    const e = withList("one\ntwo")
    e.commands.focus("start")
    press(e, "Backspace")
    const b = docToBlocks(e.state.doc)[0]!
    expect(b.type).toBe("paragraph")
    expect(b.variants[0]!.content).toEqual([{ text: "one\ntwo" }])
  })

  it("`- ` and `1. ` at the start of a paragraph start a list", () => {
    for (const [md, ordered] of [["- ", false], ["* ", false], ["1. ", true]] as const) {
      const e = typing()
      typeText(e, `${md}milk`)
      const b = docToBlocks(e.state.doc)[0]!
      expect(b, md).toMatchObject({ type: "list", variants: [{ content: [{ text: "milk" }] }] })
      expect(b.attrs?.ordered === true, md).toBe(ordered)
    }
  })

  it("draws one marker per item, numbered when ordered", () => {
    const e = withList("a\nb\nc", true)
    const markers = [...e.view.dom.querySelectorAll(".pp-marker")].map((m) => m.textContent)
    expect(markers).toEqual(["1.", "2.", "3."])
    expect([...withList("a\nb").view.dom.querySelectorAll(".pp-marker")].map((m) => m.textContent)).toEqual(["•", "•"])
  })

  it("each list block keeps its own versions, with their own items", () => {
    const e = withList("one\ntwo")
    e.commands.focus("end")
    e.commands.addVariant()
    e.view.dispatch(e.state.tr.insertText("!"))
    const b = docToBlocks(e.state.doc)[0]!
    expect(b.variants.map((v) => v.content.map((r) => r.text).join(""))).toEqual(["one\ntwo", "one\ntwo!"])
  })
})
