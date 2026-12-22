import { Node } from "@tiptap/core"
import type { Node as PMNode } from "@tiptap/pm/model"
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection } from "@tiptap/pm/state"
import type { EditorView } from "@tiptap/pm/view"
import { activeVariant, MAX_VARIANTS, plainText, type Block } from "@pocketpress/schema"
import { isKeptType } from "./convert.ts"

/**
 * A block this editor can't edit (an image, or a type from a newer version of the app). The whole
 * block rides along in the node, so what goes back to the store is what came out of it: variants,
 * attrs, rev and all. It shows as a placeholder, and only deliberate deleting removes it.
 */
export const KeptBlock = Node.create({
  name: "keptBlock",
  group: "block",
  atom: true,
  draggable: false,
  // Above the core keymap, so Backspace and Delete next to a kept block are seen here first.
  priority: 200,

  addAttributes() {
    return {
      blockId: { default: null, rendered: false },
      block: { default: null, rendered: false }
    }
  },

  // Cut and paste moves the block: it travels on the clipboard as data.
  parseHTML() {
    return [{
      tag: "div[data-pp-kept]",
      getAttrs: (el) => {
        const block = parseKept(el.getAttribute("data-pp-kept"))
        return block ? { blockId: block.id, block } : false
      }
    }]
  },

  renderHTML({ node }) {
    const block = node.attrs.block as Block
    const alt = block.attrs?.["alt"]
    const text = plainText(activeVariant(block).content) || (typeof alt === "string" ? alt : "")
    return [
      "div",
      { class: "pp-kept", "data-pp-kept": JSON.stringify(block), "data-block-id": node.attrs.blockId as string | null, "data-block-type": block.type },
      ["div", { class: "pp-kept-label" }, block.type === "image" ? "Image" : "Can't be edited in this version"],
      ...(text ? [["div", { class: "pp-kept-text" }, text] as const] : [])
    ]
  },

  addProseMirrorPlugins() {
    return [keptGuardPlugin()]
  }
})

/** Clipboard data may come from anywhere: take it only when it has a block's shape. */
const parseKept = (json: string | null): Block | null => {
  try {
    const b = JSON.parse(json ?? "") as Block | null
    const ok = b !== null && typeof b.id === "string" && typeof b.type === "string" && isKeptType(b.type) &&
      typeof b.activeId === "string" && typeof b.rev === "number" &&
      Array.isArray(b.variants) && b.variants.length >= 1 && b.variants.length <= MAX_VARIANTS &&
      b.variants.every((v) => typeof v?.id === "string" && Array.isArray(v.content) && v.content.every((r: { text?: unknown } | null) => typeof r?.text === "string"))
    return ok ? b : null
  } catch {
    return null
  }
}

const selectedKept = (view: EditorView): NodeSelection | null => {
  const s = view.state.selection
  return s instanceof NodeSelection && s.node.type.name === "keptBlock" ? s : null
}

/** A new paragraph below the selected block, with the caret in it. */
const paragraphBelow = (view: EditorView, at: number) => {
  const tr = view.state.tr.insert(at, view.state.schema.nodes["variantBlock"]!.createAndFill()!)
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, at + 1)).scrollIntoView())
}

/** An empty block with nothing else to keep (no other versions) can go when the writer backs out of it. */
const isBlank = (node: PMNode) => node.content.size === 0 && (node.attrs.variants as ReadonlyArray<unknown>).length <= 1

const keptGuardPlugin = () =>
  new Plugin({
    key: new PluginKey("keptBlockGuard"),
    props: {
      // Typing or pasting over a selected block would replace it: write below it instead.
      handleTextInput(view, _from, _to, text) {
        const kept = selectedKept(view)
        if (!kept) return false
        paragraphBelow(view, kept.to)
        view.dispatch(view.state.tr.insertText(text))
        return true
      },
      handlePaste(view) {
        const kept = selectedKept(view)
        if (kept) paragraphBelow(view, kept.to)
        return false
      },
      // Backspace or Delete beside the block only selects it; pressing again removes it.
      handleKeyDown(view, event) {
        if (event.key !== "Backspace" && event.key !== "Delete") return false
        const back = event.key === "Backspace"
        const { selection, doc } = view.state
        if (!selection.empty) return false
        const { $from } = selection
        if ($from.depth !== 1 || $from.parentOffset !== (back ? 0 : $from.parent.content.size)) return false
        const boundary = back ? $from.before() : $from.after()
        const $boundary = doc.resolve(boundary)
        const neighbour = back ? $boundary.nodeBefore : $boundary.nodeAfter
        if (neighbour?.type.name !== "keptBlock") return false
        const at = back ? boundary - neighbour.nodeSize : boundary
        const tr = view.state.tr
        if ($from.parent.type.name === "variantBlock" && isBlank($from.parent)) tr.delete($from.before(), $from.after())
        const pos = tr.mapping.map(at)
        const found = tr.doc.nodeAt(pos) ? NodeSelection.create(tr.doc, pos) : Selection.near(tr.doc.resolve(pos))
        view.dispatch(tr.setSelection(found).scrollIntoView())
        return true
      }
    }
  })
