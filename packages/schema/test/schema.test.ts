import { Result, Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  addVariant, applyBlockOp, Block, cycleVariant, dropVariant, MAX_VARIANTS, pruneUnchosenAi, resolveBlock,
  type Variant
} from "../src/index.ts"

const t = "2026-01-01T00:00:00.000Z"
const v = (id: string, text: string, source: "human" | "ai" = "human"): Variant => ({
  id, content: [{ text }], source, createdAt: t
})
const block = (variants: Array<Variant>, activeId = variants[0]!.id, rev = 3): Block => ({
  id: "b1", type: "paragraph", variants, activeId, rev
})

describe("Block schema", () => {
  it("rejects more than MAX_VARIANTS variants and zero variants", () => {
    const decode = Schema.decodeUnknownExit(Block)
    const many = Array.from({ length: MAX_VARIANTS + 1 }, (_, i) => v(`v${i}`, "x"))
    expect(decode(block(many))._tag).toBe("Failure")
    expect(decode({ ...block([v("a", "x")]), variants: [] })._tag).toBe("Failure")
    expect(decode(block([v("a", "x")]))._tag).toBe("Success")
  })
})

describe("variants", () => {
  it("fails at the cap instead of dropping silently", () => {
    const full = block(Array.from({ length: MAX_VARIANTS }, (_, i) => v(`v${i}`, `t${i}`)))
    const r = addVariant(full, v("new", "n"))
    expect(Result.isFailure(r)).toBe(true)
    const ok = addVariant(block([v("a", "x")]), v("b", "y"), { activate: true })
    expect(Result.isSuccess(ok) && ok.success.activeId).toBe("b")
  })

  it("cycles with wraparound and bumps rev", () => {
    const b = block([v("a", "1"), v("b", "2"), v("c", "3")])
    expect(cycleVariant(b, 1).activeId).toBe("b")
    expect(cycleVariant(b, -1).activeId).toBe("c")
    expect(cycleVariant(b, 1).rev).toBe(4)
  })

  it("never drops the last variant and re-points activeId", () => {
    expect(dropVariant(block([v("a", "1")]), "a").variants).toHaveLength(1)
    expect(dropVariant(block([v("a", "1"), v("b", "2")]), "a").activeId).toBe("b")
  })

  it("resolves alt marks to their active text and keeps other marks", () => {
    const b: Block = {
      ...block([v("a", "")]),
      variants: [{
        ...v("a", ""),
        content: [
          { text: "A " },
          { text: "quick", marks: [{ type: "alt", altId: "x", options: ["fast", "quick"], activeIndex: 1 }, { type: "bold" }] }
        ]
      }]
    }
    expect(resolveBlock(b).content).toEqual([{ text: "A " }, { text: "quick", marks: [{ type: "bold" }] }])
  })

  it("prunes unchosen AI variants only", () => {
    const b = block([v("a", "1"), v("b", "2", "ai"), v("c", "3")], "b")
    expect(pruneUnchosenAi(b).variants.map((x) => x.id)).toEqual(["a", "b", "c"])
    expect(pruneUnchosenAi({ ...b, activeId: "a" }).variants.map((x) => x.id)).toEqual(["a", "c"])
  })
})

describe("applyBlockOp (per-block conflict rule)", () => {
  const server = block([v("a", "server text")])

  it("accepts when baseRev matches", () => {
    const r = applyBlockOp(server, { opId: "o1", blockId: "b1", baseRev: 3, block: block([v("a", "mine")]) }, t)
    expect(r._tag).toBe("Accepted")
    expect(r.block.rev).toBe(4)
  })

  it("keeps both versions on a stale baseRev", () => {
    const r = applyBlockOp(server, { opId: "o1", blockId: "b1", baseRev: 2, block: block([v("a", "other device")]) }, t)
    expect(r._tag).toBe("Conflict")
    expect(r.block.conflict).toBe(true)
    expect(r.block.activeId).toBe("a")
    expect(r.block.variants.map((x) => x.content[0]!.text)).toEqual(["server text", "other device"])
  })

  it("is a no-op when the incoming text already exists", () => {
    const r = applyBlockOp(server, { opId: "o1", blockId: "b1", baseRev: 1, block: block([v("z", "server text")]) }, t)
    expect(r._tag).toBe("Unchanged")
  })

  it("keeps a version whose words match but whose formatting differs", () => {
    const bold: Variant = { id: "z", content: [{ text: "server text", marks: [{ type: "bold" }] }], source: "human", createdAt: t }
    const r = applyBlockOp(server, { opId: "o1", blockId: "b1", baseRev: 1, block: block([bold]) }, t)
    expect(r._tag).toBe("Conflict")
    expect(r.block.variants.at(-1)!.content).toEqual(bold.content)
  })

  it("makes room at the cap by evicting a non-active AI variant first", () => {
    const full = block([v("a", "1"), v("b", "2"), v("c", "3", "ai"), v("d", "4"), v("e", "5")])
    const r = applyBlockOp(full, { opId: "o", blockId: "b1", baseRev: 0, block: block([v("x", "new")]) }, t)
    expect(r.block.variants).toHaveLength(MAX_VARIANTS)
    expect(r.block.variants.map((x) => x.id)).not.toContain("c")
  })
})
