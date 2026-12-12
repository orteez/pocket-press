import { describe, expect, it } from "vitest"
import type { Block } from "../src/content.ts"
import { blockKey, mergeBlocks } from "../src/sync.ts"

const t = "2026-01-01T00:00:00.000Z"
const b = (id: string, text: string, rev = 1): Block => ({
  id, type: "paragraph", rev, activeId: `${id}_v`,
  variants: [{ id: `${id}_v`, content: [{ text }], source: "human", createdAt: t }]
})
const texts = (blocks: ReadonlyArray<Block>) => blocks.map((x) => `${x.id}:${x.variants.map((v) => v.content[0]?.text).join("|")}`)

describe("mergeBlocks", () => {
  const base = [b("a", "A"), b("b", "B"), b("c", "C")]

  it("takes each side's changes to different blocks", () => {
    const local = [b("a", "A local"), b("b", "B"), b("c", "C")]
    const remote = [b("a", "A", 1), b("b", "B remote", 2), b("c", "C")]
    expect(texts(mergeBlocks(base, local, remote, t))).toEqual(["a:A local", "b:B remote", "c:C"])
  })

  it("keeps both texts when both changed one block, with the server's rev", () => {
    const merged = mergeBlocks(base, [b("a", "mine"), b("b", "B"), b("c", "C")], [b("a", "theirs", 4), b("b", "B"), b("c", "C")], t)
    expect(texts(merged)[0]).toBe("a:theirs|mine")
    expect(merged[0]!.conflict).toBe(true)
    expect(merged[0]!.rev).toBe(4)
  })

  it("doesn't mistake a different key order for an edit", () => {
    const { id, type, rev, activeId, variants } = b("a", "A")
    const reordered = { variants, activeId, rev: 7, type, id } as Block
    expect(blockKey(reordered)).toBe(blockKey(b("a", "A")))
    const merged = mergeBlocks(base, [reordered, b("b", "B"), b("c", "C")], [b("a", "A remote", 2), b("b", "B"), b("c", "C")], t)
    expect(texts(merged)[0]).toBe("a:A remote")
    expect(merged[0]!.conflict).toBeUndefined()
  })

  it("adds nothing when both made the same change", () => {
    const merged = mergeBlocks(base, [b("a", "same"), b("b", "B"), b("c", "C")], [b("a", "same", 2), b("b", "B"), b("c", "C")], t)
    expect(texts(merged)[0]).toBe("a:same")
    expect(merged[0]!.conflict).toBeUndefined()
  })

  it("follows the server's order and deletions when this device only edited text", () => {
    const local = [b("a", "A"), b("b", "B"), b("c", "C local")]
    const remote = [b("c", "C"), b("x", "X new"), b("a", "A")]
    expect(texts(mergeBlocks(base, local, remote, t))).toEqual(["c:C local", "x:X new", "a:A"])
  })

  it("keeps a block the server deleted if this device edited it", () => {
    const local = [b("a", "A"), b("b", "B edited"), b("c", "C")]
    const remote = [b("a", "A"), b("c", "C")]
    expect(texts(mergeBlocks(base, local, remote, t))).toEqual(["a:A", "b:B edited", "c:C"])
  })

  it("keeps a block this device deleted if the server edited it", () => {
    const local = [b("a", "A"), b("c", "C")]
    const remote = [b("a", "A"), b("b", "B remote", 2), b("c", "C")]
    expect(texts(mergeBlocks(base, local, remote, t))).toEqual(["a:A", "b:B remote", "c:C"])
  })

  it("follows this device's structure and slots in the server's new blocks", () => {
    const local = [b("a", "A"), b("n", "new here"), b("b", "B"), b("c", "C")]
    const remote = [b("a", "A"), b("b", "B"), b("y", "new there"), b("c", "C")]
    expect(texts(mergeBlocks(base, local, remote, t))).toEqual(["a:A", "n:new here", "b:B", "y:new there", "c:C"])
  })

  it("drops blocks deleted on one side and untouched on the other", () => {
    const local = [b("a", "A"), b("c", "C")]
    const remote = [b("a", "A"), b("b", "B"), b("c", "C")]
    expect(texts(mergeBlocks(base, local, remote, t))).toEqual(["a:A", "c:C"])
  })

  it("with an empty base (never synced), keeps both sides' blocks", () => {
    expect(texts(mergeBlocks([], [b("a", "A")], [b("z", "Z")], t))).toEqual(["z:Z", "a:A"])
  })
})
