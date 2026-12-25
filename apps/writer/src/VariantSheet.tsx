import type { Editor } from "@tiptap/core"
import { useEditorState } from "@tiptap/react"
import { variantNodeToBlock } from "@pocketpress/editor"
import { MAX_VARIANTS, plainText, type Variant } from "@pocketpress/schema"
import { useState } from "react"
import { undoable } from "./Toast.tsx"
import { diffWords, isLightEdit } from "./wordDiff.ts"

export const findBlockPos = (editor: Editor, blockId: string): number | null => {
  let found: number | null = null
  editor.state.doc.forEach((n, pos) => {
    if (n.attrs.blockId === blockId) found = pos
  })
  return found
}

const label = (v: Variant, i: number) =>
  v.source === "ai" ? `AI${v.mode ? ` · ${v.mode}` : ""}${v.stale ? " · stale" : ""}` : v.id.includes("~") ? "From another device" : i === 0 ? "Original" : `Mine ${i + 1}`

/** `to`, with what changed from `from` marked. */
export const Changes = ({ from, to }: { from: string; to: string }) => diffWords(from, to).map((c, i) =>
  c.kind === "add" ? <ins key={i} className="diff-add">{c.text}</ins>
  : c.kind === "del" ? <del key={i} className="diff-del">{c.text}</del>
  : <span key={i}>{c.text}</span>
)

/**
 * All versions of one block. Also the "you hit the cap, drop one" prompt (README §2.2)
 * and the conflict picker (README §6): all three are the same list.
 */
export const VariantSheet = ({ editor, blockId, limit, onRoom, onSuggest, onFix, onDone }: {
  editor: Editor
  blockId: string
  limit: boolean
  /** With `limit`: what to do once a version was dropped, instead of adding a copy of the text in use. That text then can't be the one dropped. */
  onRoom?: () => void
  /** The writer wants wording suggestions. Absent when there is no AI. */
  onSuggest?: (() => void) | undefined
  /** The writer wants mistakes found. Absent when there is no AI. */
  onFix?: (() => void) | undefined
  onDone: () => void
}) => {
  /** The writer's choice for the whole list. Until they make one, only light edits are marked. */
  const [showDiff, setShowDiff] = useState<boolean | null>(null)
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

  const activeVariant = block.variants.find((v) => v.id === block.activeId) ?? block.variants[0]
  const activeText = activeVariant ? plainText(activeVariant.content) : ""

  const marked = new Set(block.variants.filter((v) => {
    const text = plainText(v.content)
    return v.id !== block.activeId && text && (showDiff ?? isLightEdit(activeText, text))
  }).map((v) => v.id))
  // "Hide changes" only once there is nothing left to show.
  const allMarked = block.variants.every((v) => v.id === block.activeId || !plainText(v.content) || marked.has(v.id))

  const choose = (id: string) => {
    const p = findBlockPos(editor, blockId)
    if (p === null) return
    editor.commands.setActiveVariant(id, p)
    onDone()
  }
  const drop = (id: string) => {
    const p = findBlockPos(editor, blockId)
    if (p === null) return
    if (limit) {
      editor.commands.dropVariant(id, p)
      // Room made: finish what the writer was trying to do.
      if (onRoom) return onRoom()
      editor.commands.addVariant({}, findBlockPos(editor, blockId) ?? undefined)
      onDone()
      return
    }
    const index = block.variants.findIndex((v) => v.id === id)
    const variant = block.variants[index]
    if (!variant || !editor.commands.dropVariant(id, p)) return
    const wasActive = variant.id === block.activeId
    undoable({
      key: `version:${blockId}:${id}`,
      message: `Deleted “${label(variant, index)}” version`,
      // The toast lives above the sheet, so Undo still works after the sheet closes.
      undo: () => {
        if (editor.isDestroyed) return
        const at = findBlockPos(editor, blockId)
        if (at !== null) editor.commands.restoreVariant(variant, index, wasActive, at)
      },
      // Nothing to commit (the delete already happened), but leaving the post must take the toast down.
      commit: () => {}
    })
  }

  return (
    <div className="variant-sheet">
      {limit && (
        <p className="sheet-note">A block holds up to {MAX_VARIANTS} versions. Drop one to add another.</p>
      )}
      {block.conflict && !limit && (
        <p className="sheet-note">You edited this on two devices. Both versions are kept; pick the one to use.</p>
      )}
      {block.variants.length > 1 && (
        <div className="variant-sheet-bar">
          <span className="variant-sheet-hint">Comparing against active version</span>
          <button type="button" className="variant-diff-toggle" aria-pressed={allMarked} onClick={() => setShowDiff(!allMarked)}>
            {allMarked ? "Hide changes" : "Show changes"}
          </button>
        </div>
      )}
      <ul>
        {block.variants.map((v, i) => {
          const isActive = v.id === block.activeId
          const text = plainText(v.content)
          return (
            <li key={v.id} className={isActive ? "is-active" : ""}>
              <button type="button" className="variant-pick" disabled={onRoom !== undefined} onClick={() => choose(v.id)}>
                <span className="variant-head">
                  <span className={`variant-tag${v.source === "ai" ? " is-ai" : ""}`}>{label(v, i)}</span>
                  {isActive && <span className="variant-current">Active</span>}
                </span>
                <span className="variant-text">
                  {!text ? (
                    <em>empty</em>
                  ) : marked.has(v.id) ? (
                    <Changes from={activeText} to={text} />
                  ) : (
                    text
                  )}
                </span>
              </button>
              {block.variants.length > 1 && !(onRoom && isActive) && (
                <button type="button" className="variant-drop" aria-label={`Delete version: ${label(v, i)}`} onClick={() => drop(v.id)}>
                  Delete
                </button>
              )}
            </li>
          )
        })}
      </ul>
      {!limit && block.variants.length < MAX_VARIANTS && (
        <button type="button" className="primary-btn" onClick={() => {
          editor.chain().addVariant({}, findBlockPos(editor, blockId) ?? undefined).focus().run()
          onDone()
        }}>+ New version from the current text</button>
      )}
      {!limit && activeText.trim() && (
        <div className="variant-ai-actions">
          {onSuggest && (block.type === "paragraph" || block.type === "list") && (
            <button type="button" className="link-btn" onClick={onSuggest}>Suggest wording</button>
          )}
          {onFix && block.type !== "quote" && (
            <button type="button" className="link-btn" onClick={onFix}>Fix mistakes</button>
          )}
        </div>
      )}
    </div>
  )
}
