import { Node, type Editor } from "@tiptap/core"
import { DOMSerializer, type DOMOutputSpec, type Node as PMNode } from "@tiptap/pm/model"
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection } from "@tiptap/pm/state"
import type { EditorView } from "@tiptap/pm/view"
import { activeVariant, imageIdOf, MAX_VARIANTS, plainText, type Block } from "@pocketpress/schema"
import { imageView, type ImageViewOptions } from "./image-view.ts"
import { isKeptType } from "./convert.ts"

/**
 * A block this editor can't edit (an image, or a type from a newer version of the app). The whole
 * block rides along in the node, so what goes back to the store is what came out of it: variants,
 * attrs, rev and all. It shows as a placeholder, and only deliberate deleting removes it.
 */
export const KeptBlock = Node.create<{ image: ImageViewOptions | undefined }>({
  name: "keptBlock",
  group: "block",
  atom: true,
  draggable: false,
  // Above the core keymap, so Backspace and Delete next to a kept block are seen here first.
  priority: 200,

  addOptions() {
    return { image: undefined }
  },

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
    return keptSpec(node)
  },

  // An uploaded picture is shown; everything else kept is the plain placeholder above.
  addNodeView() {
    return ({ node }) => {
      const block = node.attrs.block as Block
      const { image } = this.options
      if (image && block.type === "image" && imageIdOf(block.attrs)) return imageView(node, image)
      return { dom: DOMSerializer.renderSpec(document, keptSpec(node)).dom as HTMLElement }
    }
  },

  addProseMirrorPlugins() {
    return [keptGuardPlugin()]
  }
})

const keptSpec = (node: PMNode): DOMOutputSpec => {
    const block = node.attrs.block as Block
    const alt = block.attrs?.["alt"]
    const text = plainText(activeVariant(block).content) || (typeof alt === "string" ? alt : "")
    return [
      "div",
      { class: "pp-kept", "data-pp-kept": JSON.stringify(block), "data-block-id": node.attrs.blockId as string | null, "data-block-type": block.type },
      ["div", { class: "pp-kept-label" }, block.type === "image" ? "Image" : "Can't be edited in this version"],
      ...(text ? [["div", { class: "pp-kept-text" }, text] as const] : [])
    ]
}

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

/** The kept block with this id, and where it is. */
export const findKept = (doc: PMNode, blockId: string): { pos: number; block: Block } | undefined => {
  let found: { pos: number; block: Block } | undefined
  doc.forEach((node, pos) => {
    if (!found && node.type.name === "keptBlock" && node.attrs.blockId === blockId) found = { pos, block: node.attrs.block as Block }
  })
  return found
}

/** The writer changed a kept block (a picture's caption or description). One undoable step; the block's rev goes up. */
export const updateKept = (editor: Editor, blockId: string, change: (block: Block) => Block): void => {
  const found = findKept(editor.state.doc, blockId)
  if (!found) return
  const next = change(found.block)
  if (next === found.block) return
  const node = editor.state.doc.nodeAt(found.pos)!
  editor.view.dispatch(editor.state.tr.setNodeMarkup(found.pos, undefined, { ...node.attrs, block: { ...next, rev: found.block.rev + 1 } }))
}

/** Put a new block of a kept type (a picture) where the writer is, with somewhere to keep typing below it. */
export const insertKept = (editor: Editor, block: Block): void => {
  const { state } = editor
  const { selection, schema } = state
  const kept = schema.nodes["keptBlock"]!.create({ blockId: block.id, block })
  const $from = selection.$from
  const tr = state.tr
  let at: number
  if (selection instanceof NodeSelection || $from.depth < 1) {
    at = selection.to
    tr.insert(at, kept)
  } else {
    const current = $from.node(1)
    const empty = current.type.name === "variantBlock" && current.attrs.blockType === "paragraph" && isBlank(current)
    at = empty ? $from.before(1) : $from.after(1)
    if (empty) tr.replaceWith(at, $from.after(1), kept)
    else tr.insert(at, kept)
  }
  const after = at + kept.nodeSize
  if (tr.doc.nodeAt(after)?.type.name !== "variantBlock") tr.insert(after, schema.nodes["variantBlock"]!.createAndFill()!)
  editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, after + 1)).scrollIntoView())
}
