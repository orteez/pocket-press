import type { JSONContent } from "@tiptap/core"
import type { Node as PMNode } from "@tiptap/pm/model"
import type { Block, BlockType, Mark, TextRun, Variant } from "@pocketpress/schema"
import { newId, nowIso } from "./ids.ts"

/** Block types the editor can render as an editable `variantBlock` text node. */
export type TextBlockType = Extract<BlockType, "paragraph" | "heading" | "quote">

export interface VariantBlockAttrs {
  blockId: string | null
  blockType: TextBlockType
  level: number
  /** All variants. The active one's `content` is refreshed from the live node on swap/serialize. */
  variants: Array<Variant>
  activeId: string | null
  rev: number
  conflict: boolean
}

const markToJson = (m: Mark): { type: string; attrs?: Record<string, unknown> } => {
  switch (m.type) {
    case "link":
      return { type: "link", attrs: { href: m.href } }
    case "alt":
      return { type: "alt", attrs: { altId: m.altId, options: [...m.options], activeIndex: m.activeIndex } }
    default:
      return { type: m.type }
  }
}

export const runsToContent = (runs: ReadonlyArray<TextRun>): Array<JSONContent> =>
  runs
    .filter((r) => r.text.length > 0)
    .map((r) => {
      const marks = r.marks?.map(markToJson)
      return marks && marks.length > 0 ? { type: "text", text: r.text, marks } : { type: "text", text: r.text }
    })

/**
 * Read a text block's live inline content as TextRuns. The text inside an `alt` span is
 * authoritative for the active option, so edits made in place are written back into `options`.
 */
export const nodeToRuns = (node: PMNode): Array<TextRun> => {
  const altText = new Map<string, string>()
  node.forEach((child) => {
    const alt = child.marks.find((m) => m.type.name === "alt")
    if (alt && child.isText) {
      const id = alt.attrs.altId as string
      altText.set(id, (altText.get(id) ?? "") + child.text)
    }
  })

  const runs: Array<TextRun> = []
  node.forEach((child) => {
    if (!child.isText || !child.text) return
    const marks: Array<Mark> = []
    for (const m of child.marks) {
      switch (m.type.name) {
        case "bold":
        case "italic":
        case "code":
          marks.push({ type: m.type.name })
          break
        case "link":
          marks.push({ type: "link", href: String(m.attrs.href ?? "") })
          break
        case "alt": {
          const options = [...(m.attrs.options as Array<string>)]
          const activeIndex = Math.min(Math.max(0, m.attrs.activeIndex as number), options.length - 1)
          options[activeIndex] = altText.get(m.attrs.altId as string) ?? options[activeIndex]!
          marks.push({ type: "alt", altId: m.attrs.altId as string, options, activeIndex })
          break
        }
      }
    }
    runs.push(marks.length > 0 ? { text: child.text, marks } : { text: child.text })
  })
  return runs
}

const toTextBlockType = (t: BlockType): TextBlockType =>
  t === "heading" || t === "quote" ? t : "paragraph"

/** Post blocks -> Tiptap document JSON. */
export const blocksToDoc = (blocks: ReadonlyArray<Block>): JSONContent => ({
  type: "doc",
  content: blocks.map((b): JSONContent => {
    if (b.type === "divider") return { type: "horizontalRule", attrs: { blockId: b.id } }
    const active = b.variants.find((v) => v.id === b.activeId) ?? b.variants[0]!
    const attrs: VariantBlockAttrs = {
      blockId: b.id,
      blockType: toTextBlockType(b.type),
      level: typeof b.attrs?.level === "number" ? b.attrs.level : 2,
      variants: b.variants.map((v) => ({ ...v })),
      activeId: active.id,
      rev: b.rev,
      conflict: b.conflict ?? false
    }
    const content = runsToContent(active.content)
    return content.length > 0 ? { type: "variantBlock", attrs, content } : { type: "variantBlock", attrs }
  })
})

/** Tiptap document -> Post blocks, folding live text back into the active variant. */
export const docToBlocks = (doc: PMNode): Array<Block> => {
  const blocks: Array<Block> = []
  doc.forEach((node) => {
    if (node.type.name === "horizontalRule") {
      const id = (node.attrs.blockId as string | null) ?? newId("b_")
      // Dividers have no text, so their single variant is canonical and carries no real timestamp.
      const v: Variant = { id: `${id}_v`, content: [], source: "human", createdAt: new Date(0).toISOString() }
      blocks.push({ id, type: "divider", variants: [v], activeId: v.id, rev: 0 })
      return
    }
    if (node.type.name !== "variantBlock") return
    blocks.push(variantNodeToBlock(node))
  })
  return blocks
}

export const variantNodeToBlock = (node: PMNode): Block => {
  const a = node.attrs as VariantBlockAttrs
  const live = nodeToRuns(node)
  const variants = a.variants.length > 0
    ? a.variants.map((v) => (v.id === a.activeId ? { ...v, content: live } : v))
    : [{ id: a.activeId ?? newId("v_"), content: live, source: "human" as const, createdAt: nowIso() }]
  const base: Block = {
    id: a.blockId ?? newId("b_"),
    type: a.blockType,
    variants,
    activeId: a.activeId ?? variants[0]!.id,
    rev: a.rev
  }
  return {
    ...base,
    ...(a.blockType === "heading" ? { attrs: { level: a.level } } : {}),
    ...(a.conflict ? { conflict: true } : {})
  }
}
