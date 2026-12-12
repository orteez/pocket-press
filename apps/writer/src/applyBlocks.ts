import { blocksToDoc, docToBlocks, INTERNAL } from "@pocketpress/editor"
import type { Block } from "@pocketpress/schema"
import type { Editor } from "@tiptap/core"
import { canonical } from "./local/store.ts"

/** Marks transactions that bring in changes from elsewhere, so the editor doesn't save them back. */
export const FROM_STORE = "pp-from-store"

/**
 * Bring the editor in line with `blocks` (synced in from elsewhere) while the writer may be
 * looking at it: only blocks that differ are replaced, so the cursor stays put in the others.
 * Not added to undo history: undo shouldn't take back another device's edit.
 */
export const applyBlocks = (editor: Editor, blocks: ReadonlyArray<Block>): void => {
  const current = docToBlocks(editor.state.doc)
  if (current.length === blocks.length && current.every((b, i) => canonical(b) === canonical(blocks[i]!))) return
  const { state } = editor
  const nodes = blocksToDoc(blocks).content!.map((json) => state.schema.nodeFromJSON(json))
  let tr = state.tr.setMeta(INTERNAL, true).setMeta(FROM_STORE, true).setMeta("addToHistory", false)

  if (current.length === blocks.length && current.every((b, i) => b.id === blocks[i]!.id)) {
    // Same blocks, same order: replace just the changed ones, last first so positions hold.
    const positions: Array<number> = []
    state.doc.forEach((_node, pos) => void positions.push(pos))
    for (let i = blocks.length - 1; i >= 0; i--) {
      if (canonical(current[i]!) === canonical(blocks[i]!)) continue
      const pos = positions[i]!
      tr = tr.replaceWith(pos, pos + state.doc.child(i).nodeSize, nodes[i]!)
    }
  } else {
    // Blocks added, removed or moved: replace the lot and keep the cursor about where it was.
    const anchor = state.selection.anchor
    tr = tr.replaceWith(0, state.doc.content.size, nodes)
    editor.view.dispatch(tr)
    editor.commands.setTextSelection(Math.min(anchor, editor.state.doc.content.size - 1))
    return
  }
  editor.view.dispatch(tr)
}
