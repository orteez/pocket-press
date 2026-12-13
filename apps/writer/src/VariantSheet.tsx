import type { Editor } from "@tiptap/core"
import { useEditorState } from "@tiptap/react"
import { variantNodeToBlock } from "@pocketpress/editor"
import { MAX_VARIANTS, plainText, type Variant } from "@pocketpress/schema"

export const findBlockPos = (editor: Editor, blockId: string): number | null => {
  let found: number | null = null
  editor.state.doc.forEach((n, pos) => {
    if (n.attrs.blockId === blockId) found = pos
  })
  return found
}

const label = (v: Variant, i: number) =>
  v.source === "ai" ? `AI${v.mode ? ` · ${v.mode}` : ""}` : v.id.includes("~") ? "From another device" : i === 0 ? "Original" : `Mine ${i + 1}`

/**
 * All versions of one block. Also the "you hit the cap, drop one" prompt (README §2.2)
 * and the conflict picker (README §6): all three are the same list.
 */
export const VariantSheet = ({ editor, blockId, limit, onDone }: {
  editor: Editor
  blockId: string
  limit: boolean
  onDone: () => void
}) => {
  // The editor doesn't re-render React on its own changes; follow the block so a dropped
  // version disappears from this list at once.
  const block = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      const pos = findBlockPos(e, blockId)
      const node = pos === null ? null : e.state.doc.nodeAt(pos)
      return node ? variantNodeToBlock(node) : null
    }
  })
  if (!block) return <p className="sheet-empty">Block not found.</p>

  const choose = (id: string) => {
    const p = findBlockPos(editor, blockId)
    if (p === null) return
    editor.commands.setActiveVariant(id, p)
    onDone()
  }
  const drop = (id: string) => {
    const p = findBlockPos(editor, blockId)
    if (p === null) return
    editor.commands.dropVariant(id, p)
    if (limit) {
      // Room made: finish what the writer was trying to do.
      editor.commands.addVariant({}, findBlockPos(editor, blockId) ?? undefined)
      onDone()
    }
  }

  return (
    <div className="variant-sheet">
      {limit && (
        <p className="sheet-note">A block holds up to {MAX_VARIANTS} versions. Drop one to add another.</p>
      )}
      {block.conflict && !limit && (
        <p className="sheet-note">You edited this on two devices. Both versions are kept; pick the one to use.</p>
      )}
      <ul>
        {block.variants.map((v, i) => (
          <li key={v.id} className={v.id === block.activeId ? "is-active" : ""}>
            <button type="button" className="variant-pick" onClick={() => choose(v.id)}>
              <span className={`variant-tag${v.source === "ai" ? " is-ai" : ""}`}>{label(v, i)}</span>
              <span className="variant-text">{plainText(v.content) || <em>empty</em>}</span>
            </button>
            {block.variants.length > 1 && (
              <button type="button" className="variant-drop" aria-label="Delete this version" onClick={() => drop(v.id)}>
                Delete
              </button>
            )}
          </li>
        ))}
      </ul>
      {!limit && block.variants.length < MAX_VARIANTS && (
        <button type="button" className="primary-btn" onClick={() => {
          editor.chain().addVariant({}, findBlockPos(editor, blockId) ?? undefined).focus().run()
          onDone()
        }}>+ New version from the current text</button>
      )}
    </div>
  )
}
