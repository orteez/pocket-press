// @vitest-environment happy-dom
import { Editor } from "@tiptap/core"
import { afterEach, describe, expect, it } from "vitest"
import type { Block, Variant } from "@pocketpress/schema"
import { blocksToDoc, classify, commitStep, docToBlocks, findAlt, insertKept, normalizeHref, pocketPressExtensions, updateKept } from "../src/index.ts"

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

  it("restoreVariant undoes dropVariant: same version, same place, active again if it was", () => {
    const e = make()
    const block = () => docToBlocks(e.state.doc).find((x) => x.id === "b2")!
    const before = block()
    const p2 = before.variants[1]!
    e.commands.dropVariant("p2", posOf(e, "b2"))
    expect(block().variants.map((x) => x.id)).toEqual(["p1", "p3"])
    expect(e.commands.restoreVariant(p2, 1, false, posOf(e, "b2"))).toBe(true)
    expect(block().variants).toEqual(before.variants)
    expect(block().activeId).toBe("p1")

    // The active one: its text comes back on screen.
    const p1 = block().variants[0]!
    e.commands.dropVariant("p1", posOf(e, "b2"))
    expect(e.state.doc.nodeAt(posOf(e, "b2"))!.textContent).toBe("Second")
    e.commands.restoreVariant(p1, 0, true, posOf(e, "b2"))
    expect(block().activeId).toBe("p1")
    expect(e.state.doc.nodeAt(posOf(e, "b2"))!.textContent).toBe("First")
    expect(block().variants.map((x) => x.id)).toEqual(["p1", "p2", "p3"])
    // Already there: refused.
    expect(e.commands.restoreVariant(p1, 0, true, posOf(e, "b2"))).toBe(false)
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

describe("moving blocks", () => {
  const order = (e: Editor) => docToBlocks(e.state.doc).map((b) => b.id)

  it("moves the block with the caret past its neighbour, caret and revs unchanged", () => {
    const e = make()
    const before = docToBlocks(e.state.doc)
    e.commands.setTextSelection(posOf(e, "b2") + 2)
    expect(e.commands.moveBlock(-1)).toBe(true)
    expect(order(e).slice(0, 2)).toEqual(["b2", "b1"])
    expect(e.state.selection.from).toBe(posOf(e, "b2") + 2)
    expect(e.commands.moveBlock(1)).toBe(true)
    expect(docToBlocks(e.state.doc)).toEqual(before)
    expect(e.state.selection.from).toBe(posOf(e, "b2") + 2)
  })

  it("stops at either end of the post", () => {
    const e = make()
    const ids = order(e)
    e.commands.setTextSelection(posOf(e, ids[0]!) + 1)
    expect(e.commands.moveBlock(-1)).toBe(false)
    e.commands.setTextSelection(posOf(e, ids.at(-1)!) + 1)
    expect(e.commands.moveBlock(1)).toBe(false)
    expect(order(e)).toEqual(ids)
  })

  it("moves a selected divider, which stays selected", () => {
    const e = make()
    e.commands.insertContentAt(posOf(e, "b2"), { type: "horizontalRule" })
    const [first, rule, second] = order(e)
    e.commands.setNodeSelection(posOf(e, rule!))
    expect(e.commands.moveBlock(1)).toBe(true)
    expect(order(e).slice(0, 3)).toEqual([first, second, rule])
    expect(e.state.selection.from).toBe(posOf(e, rule!))
    expect(e.commands.moveBlock(-1)).toBe(true)
    expect(order(e).slice(0, 3)).toEqual([first, rule, second])
    expect(e.state.selection.from).toBe(posOf(e, rule!))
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

  it("Enter on an empty middle list item splits the list around a plain paragraph", () => {
    const e = withList("one\n\ntwo", true)
    // Position between the two hardBreaks: block starts at 0, content at 1 -> "one" (1..4), br (4..5), empty at 5, br (5..6), "two" (6..9).
    e.commands.setTextSelection(5)
    press(e, "Enter")
    const out = docToBlocks(e.state.doc)
    expect(out.map((b) => b.type)).toEqual(["list", "paragraph", "list"])
    expect(out[0]!.variants[0]!.content).toEqual([{ text: "one" }])
    expect(out[1]!.variants[0]!.content).toEqual([])
    expect(out[2]!.variants[0]!.content).toEqual([{ text: "two" }])
    expect(out[2]!.attrs?.ordered).toBe(true)
  })

  it("Backspace at the start of a heading or quote converts it back to a paragraph", () => {
    const e = typing()
    typeText(e, "## Section")
    e.commands.focus("start")
    press(e, "Backspace")
    expect(docToBlocks(e.state.doc)[0]).toMatchObject({ type: "paragraph", variants: [{ content: [{ text: "Section" }] }] })
    typeText(e, "")
    e.commands.setBlockType("quote")
    e.commands.focus("start")
    press(e, "Backspace")
    expect(docToBlocks(e.state.doc)[0]!.type).toBe("paragraph")
  })
})

describe("Enter in a quote", () => {
  const quote = (texts: Array<string>, extra: Partial<Block> = {}): Block => ({
    id: "q1", type: "quote", rev: 3, activeId: "v0", variants: texts.map((text, i) => ({ ...v(`v${i}`, text), ...(text ? {} : { content: [] }) })), ...extra
  })
  const withQuote = (b: Block) => (editor = new Editor({ extensions: pocketPressExtensions(), content: blocksToDoc([b]) }))
  const enter = (e: Editor) => {
    e.commands.focus("end")
    press(e, "Enter")
  }

  it("turns an empty quote into a paragraph: same block, caret still in it", () => {
    const e = withQuote(quote([""]))
    enter(e)
    const out = docToBlocks(e.state.doc)
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ id: "q1", type: "paragraph", rev: 4 })
    expect(e.state.selection.from).toBe(1)
  })

  it("keeps every other version and the conflict flag", () => {
    const b = quote(["", "Said before", "Said by the AI"], { conflict: true })
    const e = withQuote(b)
    enter(e)
    expect(docToBlocks(e.state.doc)).toEqual([{ ...b, type: "paragraph", rev: 4 }])
  })

  it("is undone on its own, straight after the Enter that made the empty quote", () => {
    const e = withQuote(quote(["Quoted"]))
    enter(e)
    press(e, "Enter")
    expect(docToBlocks(e.state.doc).map((b) => b.type)).toEqual(["quote", "paragraph"])
    e.commands.undo()
    const out = docToBlocks(e.state.doc)
    expect(out.map((b) => b.type)).toEqual(["quote", "quote"])
    expect(out[1]!.variants[0]!.content).toEqual([])
  })

  it("splits a quote that has text, as before", () => {
    const e = withQuote(quote(["Quoted"]))
    enter(e)
    expect(docToBlocks(e.state.doc).map((b) => b.type)).toEqual(["quote", "quote"])
  })
})

describe("editor UX upgrades", () => {
  it("formats inline **bold**, *italic*, and `code` and clears the mark after", () => {
    const e = typing()
    typeText(e, "Make **strong** and *soft* and `mono` plain")
    const runs = docToBlocks(e.state.doc)[0]!.variants[0]!.content
    expect(runs).toEqual([
      { text: "Make " },
      { text: "strong", marks: [{ type: "bold" }] },
      { text: " and " },
      { text: "soft", marks: [{ type: "italic" }] },
      { text: " and " },
      { text: "mono", marks: [{ type: "code" }] },
      { text: " plain" }
    ])
  })

  it("turns --- on an empty paragraph into a divider followed by a paragraph", () => {
    const e = typing()
    typeText(e, "---After")
    const out = docToBlocks(e.state.doc)
    expect(out.map((b) => b.type)).toEqual(["divider", "paragraph"])
    expect(out[1]!.variants[0]!.content).toEqual([{ text: "After" }])
  })

  it("inserts a divider after a non-empty paragraph via insertDivider", () => {
    const e = typing()
    typeText(e, "Above")
    expect(e.commands.insertDivider()).toBe(true)
    typeText(e, "Below")
    const out = docToBlocks(e.state.doc)
    expect(out.map((b) => b.type)).toEqual(["paragraph", "divider", "paragraph"])
    expect(out[0]!.variants[0]!.content).toEqual([{ text: "Above" }])
    expect(out[2]!.variants[0]!.content).toEqual([{ text: "Below" }])
  })

  it("parses pasted <ul> and <ol> HTML into list blocks with inline formatting", () => {
    const e = typing()
    const html = "<ul><li><p>First <strong>bold</strong></p></li><li>Second</li></ul><ol><li>One</li><li>Two</li></ol>"
    e.view.pasteHTML(html)
    const lists = docToBlocks(e.state.doc).filter((b) => b.type === "list")
    expect(lists).toHaveLength(2)
    expect(lists[0]!.attrs?.ordered).not.toBe(true)
    expect(lists[0]!.variants[0]!.content).toEqual([
      { text: "First " },
      { text: "bold", marks: [{ type: "bold" }] },
      { text: "\nSecond" }
    ])
    expect(lists[1]!.attrs?.ordered).toBe(true)
    expect(lists[1]!.variants[0]!.content).toEqual([{ text: "One\nTwo" }])
  })

  it("does not rebuild variant meta DOM nodes on every keystroke", () => {
    const e = make()
    const blockEl = e.view.dom.querySelector('.pp-block[data-block-id="b2"]')!
    const countBefore = blockEl.querySelector(".pp-count")!
    const pos = posOf(e, "b2")
    e.commands.setTextSelection(pos + 6)
    typeText(e, " typing")
    expect(blockEl.querySelector(".pp-count")).toBe(countBefore)
  })

  it("switching updates the same buttons in place, so a focused one keeps focus", () => {
    const e = make()
    const blockEl = e.view.dom.querySelector('.pp-block[data-block-id="b2"]')!
    const buttons = () => [...blockEl.querySelectorAll("button")]
    const before = buttons()
    e.commands.cycleVariant(1, posOf(e, "b2"))
    expect(buttons()).toEqual(before)
    buttons().forEach((b, i) => expect(b).toBe(before[i]))
    expect(blockEl.querySelector(".pp-count")!.textContent).toBe("AI 2/3")
    expect(blockEl.querySelector(".pp-count")!.getAttribute("aria-label")).toBe("Version 2 of 3, AI. Show all versions")
  })

  it("browsing a sync conflict leaves it open; only picking a version settles it", () => {
    const e = new Editor({
      extensions: pocketPressExtensions(),
      content: blocksToDoc(blocks.map((b) => (b.id === "b2" ? { ...b, conflict: true } : b)))
    })
    editor = e
    const attrs = () => e.state.doc.nodeAt(posOf(e, "b2"))!.attrs
    const count = () => e.view.dom.querySelector('.pp-block[data-block-id="b2"] .pp-count')!.textContent
    expect(count()).toBe("Pick one")
    e.commands.cycleVariant(1, posOf(e, "b2"))
    expect([attrs().activeId, attrs().conflict]).toEqual(["p2", true])
    e.commands.addVariant({}, posOf(e, "b2"))
    expect(attrs().conflict).toBe(true)
    e.commands.setActiveVariant("p1", posOf(e, "b2"))
    expect([attrs().activeId, attrs().conflict]).toEqual(["p1", false])
    expect(count()).toBe("1/4")
  })

  it("deleting down to one version settles a sync conflict", () => {
    const e = new Editor({
      extensions: pocketPressExtensions(),
      content: blocksToDoc(blocks.map((b) => (b.id === "b2" ? { ...b, conflict: true } : b)))
    })
    editor = e
    e.commands.dropVariant("p3", posOf(e, "b2"))
    expect(e.state.doc.nodeAt(posOf(e, "b2"))!.attrs.conflict).toBe(true)
    e.commands.dropVariant("p2", posOf(e, "b2"))
    expect(e.state.doc.nodeAt(posOf(e, "b2"))!.attrs.conflict).toBe(false)
    expect(e.view.dom.querySelector('.pp-block[data-block-id="b2"] .pp-meta')!.childElementCount).toBe(0)
  })

  it("does not hijack plain Alt+ArrowLeft/Right (macOS word navigation)", () => {
    const e = make()
    const pos = posOf(e, "b2")
    e.commands.setTextSelection(pos + 2)
    e.view.someProp("handleKeyDown", (f) => f(e.view, new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true })))
    expect(e.state.doc.nodeAt(posOf(e, "b2"))!.attrs.activeId).toBe("p1")
    e.view.someProp("handleKeyDown", (f) => f(e.view, new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, ctrlKey: true })))
    expect(e.state.doc.nodeAt(posOf(e, "b2"))!.attrs.activeId).toBe("p2")
  })

  it("calls onExitTop on ArrowUp at the top of the document", () => {
    let exited = 0
    editor = new Editor({
      extensions: pocketPressExtensions({ onExitTop: () => { exited++ } }),
      content: blocksToDoc(emptyDoc())
    })
    editor.commands.focus("start")
    editor.view.someProp("handleKeyDown", (f) => f(editor!.view, new KeyboardEvent("keydown", { key: "ArrowUp" })))
    expect(exited).toBe(1)
  })

  it("preserves a clamped caret offset inside the block when cycling variants", () => {
    const e = make()
    const pos = posOf(e, "b2")
    e.commands.setTextSelection(pos + 4) // offset 3 in "First"
    e.commands.cycleVariant(1, pos)
    const nextPos = posOf(e, "b2")
    expect(e.state.selection.from).toBe(nextPos + 4) // offset 3 in "Second"
  })
})

/** An image as a newer client would send it: versions of its caption, and attrs this editor doesn't know. */
const image: Block = {
  id: "img", type: "image", attrs: { src: "https://example.com/cat.jpg", alt: "A cat", width: 800, height: 600, focal: { x: 0.5 } },
  variants: [v("c1", "My cat"), v("c2", "A very good cat", "ai")], activeId: "c1", rev: 7, conflict: true
}
const para = (id: string, text: string): Block => ({ id, type: "paragraph", variants: [v(`${id}_v`, text)], activeId: `${id}_v`, rev: 0 })
const withImage = (list: Array<Block> = [para("a", "Before"), image, para("z", "After")]) =>
  (editor = new Editor({ extensions: pocketPressExtensions(), content: blocksToDoc(list) }))
const images = (e: Editor) => docToBlocks(e.state.doc).filter((b) => b.type === "image")
const selected = (e: Editor) => (e.state.selection as { node?: { type: { name: string } } }).node?.type.name
// Dispatched as a real key event: `commands.keyboardShortcut` would drop the selection a handler sets.
const press = (e: Editor, key: "Backspace" | "Delete" | "Enter") =>
  e.view.someProp("handleKeyDown", (f) => f(e.view, new KeyboardEvent("keydown", { key })))

describe("blocks the editor can't edit", () => {
  it("come back from the editor exactly as they went in", () => {
    const e = withImage()
    expect(docToBlocks(e.state.doc)).toEqual([para("a", "Before"), image, para("z", "After")])
    expect(e.view.dom.querySelector(".pp-kept")!.textContent).toBe("ImageMy cat")
  })

  it("include types a newer version of the app made", () => {
    const later = { ...image, id: "v1", type: "video" } as unknown as Block
    const e = withImage([later])
    expect(docToBlocks(e.state.doc)).toEqual([later])
  })

  it("stay as they are while the neighbours are edited, split, retyped and undone", () => {
    const e = withImage()
    e.commands.setTextSelection(3)
    e.commands.insertContent("x")
    e.commands.splitBlock()
    e.commands.setTextSelection(e.state.doc.content.size - 2)
    e.commands.setBlockType("heading", 3)
    e.commands.insertDivider()
    e.commands.undo()
    expect(images(e)).toEqual([image])
  })

  it("are selected by the first Backspace after them and removed only by the second", () => {
    const e = withImage()
    e.commands.setTextSelection(posOf(e, "z") + 1)
    press(e, "Backspace")
    expect(selected(e)).toBe("keptBlock")
    expect(images(e)).toEqual([image])
    press(e, "Backspace")
    expect(images(e)).toEqual([])
    e.commands.undo()
    expect(images(e)).toEqual([image])
  })

  it("are selected by the first Delete before them", () => {
    const e = withImage()
    e.commands.setTextSelection(posOf(e, "a") + 7)
    press(e, "Delete")
    expect(selected(e)).toBe("keptBlock")
    expect(docToBlocks(e.state.doc).map((b) => b.id)).toEqual(["a", "img", "z"])
  })

  it("survive Backspace in an empty paragraph below, which goes away", () => {
    const e = withImage([image, para("z", "")])
    e.commands.setTextSelection(posOf(e, "z") + 1)
    press(e, "Backspace")
    expect(docToBlocks(e.state.doc)).toEqual([image])
    expect(selected(e)).toBe("keptBlock")
  })

  it("are not replaced by typing, pasting or Enter while selected", () => {
    const e = withImage([image])
    const select = () => e.commands.setNodeSelection(posOf(e, "img"))
    select()
    typeText(e, "Hi")
    select()
    e.view.pasteText("Pasted")
    select()
    press(e, "Enter")
    expect(images(e)).toEqual([image])
    const text = docToBlocks(e.state.doc).filter((b) => b.type === "paragraph").map((b) => b.variants[0]!.content.map((r) => r.text).join(""))
    expect(text).toContain("Hi")
    expect(text).toContain("Pasted")
  })

  it("move whole when cut and pasted", () => {
    const e = withImage()
    e.commands.setNodeSelection(posOf(e, "img"))
    const { dom } = e.view.serializeForClipboard(e.state.selection.content())
    const html = dom.innerHTML
    e.commands.deleteSelection()
    expect(images(e)).toEqual([])
    e.commands.setTextSelection(e.state.doc.content.size - 1)
    e.view.pasteHTML(html)
    expect(images(e)).toEqual([image])
  })

  it("that are pasted twice get their own block ids", () => {
    const e = withImage()
    e.commands.insertContentAt(e.state.doc.content.size, { type: "keptBlock", attrs: { blockId: "img", block: image } })
    const [first, second] = images(e)
    expect(first).toEqual(image)
    expect(second!.id).not.toBe("img")
    expect(second!.attrs).toEqual(image.attrs)
  })

  it("is not made from clipboard data of the wrong shape", () => {
    const e = withImage([para("a", "Before")])
    e.commands.focus("end")
    e.view.pasteHTML(`<div data-pp-kept='{"id":"x","type":"image"}'>hello</div>`)
    expect(images(e)).toEqual([])
  })
})

describe("attrs this editor doesn't know", () => {
  const odd: Array<Block> = [
    { id: "h", type: "heading", attrs: { level: 3, anchor: "intro" }, variants: [v("hv", "Head")], activeId: "hv", rev: 0 },
    { id: "l", type: "list", attrs: { ordered: false, start: 3 }, variants: [v("lv", "one")], activeId: "lv", rev: 0 },
    { id: "p", type: "paragraph", attrs: { align: "center" }, variants: [v("pv", "Body")], activeId: "pv", rev: 0 },
    { id: "d", type: "divider", attrs: { style: "stars" }, variants: [{ id: "d_v", content: [], source: "human", createdAt: new Date(0).toISOString() }], activeId: "d_v", rev: 0 }
  ]

  it("survive the round trip and an edit", () => {
    const e = withImage(odd)
    expect(docToBlocks(e.state.doc)).toEqual(odd)
    e.commands.setTextSelection(posOf(e, "p") + 1)
    e.commands.insertContent("x")
    expect(docToBlocks(e.state.doc).map((b) => b.attrs)).toEqual(odd.map((b) => b.attrs))
  })

  it("stay with a block whose type the writer changes, without the old type's own", () => {
    const e = withImage(odd)
    e.commands.setTextSelection(posOf(e, "h") + 1)
    e.commands.setBlockType("paragraph")
    expect(docToBlocks(e.state.doc)[0]!.attrs).toEqual({ anchor: "intro" })
  })
})

const picture = (id: string, attrs: Record<string, unknown> = {}): Block => ({
  id, type: "image", attrs: { imageId: "img_abcdefghij0123456789", width: 800, height: 600, alt: "", ...attrs },
  variants: [v(`${id}_v`, "")], activeId: `${id}_v`, rev: 0
})
const shape = (e: Editor) => docToBlocks(e.state.doc).map((b) => b.type)

describe("pictures", () => {
  it("go where the writer is, with somewhere to keep typing below", () => {
    const e = withImage([para("a", "Before")])
    e.commands.setTextSelection(3)
    insertKept(e, picture("new"))
    expect(shape(e)).toEqual(["paragraph", "image", "paragraph"])
    e.commands.insertContent("After")
    expect(e.state.doc.child(2).textContent).toBe("After")
    e.commands.undo()
    e.commands.undo()
    expect(shape(e)).toEqual(["paragraph"])
  })

  it("take the place of an empty paragraph", () => {
    const e = withImage([para("a", "Before"), para("b", ""), para("z", "After")])
    e.commands.setTextSelection(posOf(e, "b") + 1)
    insertKept(e, picture("new"))
    expect(docToBlocks(e.state.doc).map((b) => b.id)).toEqual(["a", "new", "z"])
  })

  it("take a caption and description as one undoable change that bumps rev", () => {
    const e = withImage([picture("p"), para("z", "")])
    updateKept(e, "p", (b) => ({ ...b, attrs: { ...b.attrs, alt: "A boat" } }))
    expect(images(e)[0]!.attrs!.alt).toBe("A boat")
    expect(images(e)[0]!.rev).toBe(1)
    e.commands.undo()
    expect(images(e)[0]).toEqual(picture("p"))
  })
})
