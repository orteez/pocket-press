import { findKept, newId, nowIso, updateKept } from "@pocketpress/editor"
import { activeVariant, MAX_VARIANTS, plainText, type Block } from "@pocketpress/schema"
import type { Editor } from "@tiptap/core"
import { useEditorState } from "@tiptap/react"

/** Longest description a picture takes. */
const MAX_ALT = 500
const MAX_CAPTION = 2000

/** A picture's description and caption. The caption has versions like any block; the picture doesn't. */
export const ImageSheet = ({ editor, blockId }: { editor: Editor; blockId: string }) => {
  const block = useEditorState({ editor, selector: ({ editor: e }) => findKept(e.state.doc, blockId)?.block ?? null })
  if (!block) return <p className="sheet-note">This picture was removed.</p>

  const change = (f: (b: Block) => Block) => updateKept(editor, blockId, f)
  const active = activeVariant(block)
  const pick = (id: string) => change((b) => (b.activeId === id && !b.conflict ? b : { ...b, activeId: id, conflict: false }))
  const type = (text: string) =>
    change((b) => ({ ...b, variants: b.variants.map((v) => (v.id === b.activeId ? { ...v, content: text ? [{ text }] : [] } : v)) }))
  const add = () =>
    change((b) => {
      if (b.variants.length >= MAX_VARIANTS) return b
      const id = newId("v_")
      return { ...b, activeId: id, variants: [...b.variants, { id, content: activeVariant(b).content, source: "human", createdAt: nowIso() }] }
    })
  const remove = () =>
    change((b) => {
      if (b.variants.length <= 1) return b
      const rest = b.variants.filter((v) => v.id !== b.activeId)
      return { ...b, variants: rest, activeId: rest[rest.length - 1]!.id, conflict: false }
    })

  return (
    <div className="image-sheet">
      <label className="field">
        Description, for people who can't see the picture
        <textarea rows={2} maxLength={MAX_ALT} readOnly={!editor.isEditable} value={String(block.attrs?.["alt"] ?? "")}
          onChange={(e) => change((b) => ({ ...b, attrs: { ...b.attrs, alt: e.target.value } }))} />
      </label>
      <label className="field">
        Caption
        <textarea rows={2} aria-label="Caption" maxLength={MAX_CAPTION} readOnly={!editor.isEditable} value={plainText(active.content)} onChange={(e) => type(e.target.value)} />
      </label>
      {block.conflict && <p className="sheet-note">Two devices wrote different captions. Pick the one to keep.</p>}
      {(block.variants.length > 1 || block.conflict) && (
        <div className="chips" role="radiogroup" aria-label="Caption versions">
          {block.variants.map((v, i) => (
            <span key={v.id} className={`chip${v.id === active.id ? " is-active" : ""}`}>
              <button type="button" className="chip-main" role="radio" aria-checked={v.id === active.id} onClick={() => pick(v.id)}>
                {i + 1}. {plainText(v.content).slice(0, 40) || "No caption"}{v.source === "ai" ? " (AI)" : ""}
              </button>
            </span>
          ))}
        </div>
      )}
      {editor.isEditable && (
        <div className="image-sheet-actions">
          <button type="button" className="link-btn" disabled={block.variants.length >= MAX_VARIANTS} onClick={add}>New caption version</button>
          {block.variants.length > 1 && <button type="button" className="link-btn" onClick={remove}>Remove this version</button>}
        </div>
      )}
    </div>
  )
}
