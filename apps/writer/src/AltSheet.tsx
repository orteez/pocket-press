import type { Editor } from "@tiptap/core"
import { findAlt } from "@pocketpress/editor"
import { useEditorState } from "@tiptap/react"
import { useState } from "react"
import { tap, tick } from "./haptics.ts"

/** Chip picker for an inline `alt` span. */
export const AltSheet = ({ editor, altId, onDone }: { editor: Editor; altId: string; onDone: () => void }) => {
  const [draft, setDraft] = useState("")
  // Follow the document, so a removed option disappears at once.
  const info = useEditorState({ editor, selector: ({ editor: e }) => findAlt(e.state.doc, altId) })
  if (!info) return <p className="sheet-empty">This phrase no longer has alternatives.</p>

  const choose = (i: number) => {
    editor.chain().chooseAltOption(altId, i).focus(undefined, { scrollIntoView: false }).run()
    tick()
    onDone()
  }
  const add = () => {
    if (editor.commands.addAltOption(altId, draft)) {
      setDraft("")
      tap()
    }
  }

  return (
    <div className="alt-sheet">
      <div className="chips">
        {info.options.map((o, i) => (
          <span key={`${i}-${o}`} className={`chip${i === info.activeIndex ? " is-active" : ""}`}>
            <button type="button" className="chip-main" onClick={() => choose(i)}>{o}</button>
            {info.options.length > 1 && (
              <button type="button" className="chip-x" aria-label={`Remove “${o}”`}
                onClick={() => editor.commands.removeAltOption(altId, i)}>×</button>
            )}
          </span>
        ))}
      </div>
      <form className="add-row" onSubmit={(e) => { e.preventDefault(); add() }}>
        <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Another way to say it…"
          autoCapitalize="off" enterKeyHint="done" />
        <button type="submit" disabled={!draft.trim()}>Add</button>
      </form>
      <button type="button" className="link-btn" onClick={() => { editor.commands.unsetAlt(altId); onDone() }}>
        Keep “{info.options[info.activeIndex]}”, drop the rest
      </button>
    </div>
  )
}
