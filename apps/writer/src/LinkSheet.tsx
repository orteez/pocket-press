import type { Editor } from "@tiptap/core"
import { normalizeHref } from "@pocketpress/editor"
import { useEffect, useRef, useState } from "react"

/** Add, change or remove the link on the selected text. */
export const LinkSheet = ({ editor, onDone }: { editor: Editor; onDone: () => void }) => {
  const existing = (editor.getAttributes("link").href as string | undefined) ?? ""
  const [draft, setDraft] = useState(existing)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    // Focus after Sheet's 30ms dialog focus timer so the writer can type or paste immediately.
    const t = window.setTimeout(() => {
      const el = inputRef.current
      if (!el) return
      el.focus({ preventScroll: true })
      if (existing) el.select()
    }, 50)
    return () => window.clearTimeout(t)
  }, [existing])

  const save = () => {
    const result = normalizeHref(draft)
    if ("error" in result) return setError(result.error)
    // On an existing link, change the whole link; on a plain selection, link just that.
    const chain = editor.chain().focus()
    if (editor.isActive("link")) chain.extendMarkRange("link")
    chain.setLink({ href: result.href }).run()
    onDone()
  }

  return (
    <div className="link-sheet">
      <form className="add-row" onSubmit={(e) => { e.preventDefault(); save() }}>
        <input ref={inputRef} value={draft} onChange={(e) => { setDraft(e.target.value); setError(null) }} placeholder="example.com/page"
          inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} enterKeyHint="done"
          aria-label="Link address" aria-invalid={error !== null} />
        <button type="submit" disabled={!draft.trim()}>{existing ? "Update" : "Add"}</button>
      </form>
      {error && <p className="form-error" role="alert">{error}</p>}
      {existing && (
        <button type="button" className="link-btn"
          onClick={() => { editor.chain().focus().extendMarkRange("link").unsetLink().run(); onDone() }}>
          Remove link
        </button>
      )}
    </div>
  )
}
