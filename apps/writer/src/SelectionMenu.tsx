import type { Editor } from "@tiptap/core"
import { useEditorState } from "@tiptap/react"
import { useLayoutEffect, useRef, useState, type RefObject } from "react"
import { tap, tick } from "./haptics.ts"

/**
 * Floating selection bubble menu on fine-pointer (desktop) devices.
 * On touch phones, the native OS Copy/Paste callout occupies the space above a selection,
 * so mobile writers use the keyboard-docked bottom toolbar instead.
 */
export const SelectionMenu = ({ editor, frameRef, suppressed, onOpenLink }: {
  editor: Editor
  frameRef: RefObject<HTMLDivElement | null>
  suppressed: boolean
  onOpenLink: () => void
}) => {
  const menuRef = useRef<HTMLDivElement>(null)
  const [coords, setCoords] = useState<{ left: number; top: number; below: boolean } | null>(null)
  const isFinePointer = typeof window !== "undefined" && window.matchMedia?.("(hover: hover) and (pointer: fine)").matches

  const sel = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      if (!isFinePointer || suppressed || !e.isEditable) return null
      const { from, to, empty, $from, $to } = e.state.selection
      if (empty || !$from.sameParent($to)) return null
      if ($from.parent.type.name !== "variantBlock") return null
      return {
        from,
        to,
        bold: e.isActive("bold"),
        italic: e.isActive("italic"),
        code: e.isActive("code"),
        link: e.isActive("link")
      }
    }
  })

  useLayoutEffect(() => {
    if (!sel || !frameRef.current) {
      setCoords(null)
      return
    }
    try {
      const start = editor.view.coordsAtPos(sel.from)
      const end = editor.view.coordsAtPos(sel.to)
      const frame = frameRef.current.getBoundingClientRect()
      const midX = (start.left + end.right) / 2 - frame.left
      const menuW = menuRef.current?.offsetWidth ?? 210
      const left = Math.max(12 + menuW / 2, Math.min(midX, frame.width - 12 - menuW / 2))
      const topRoom = Math.min(start.top, end.top) - frame.top
      const below = topRoom < 96
      const top = below ? Math.max(start.bottom, end.bottom) - frame.top + 8 : topRoom - 8
      setCoords({ left, top, below })
    } catch {
      setCoords(null)
    }
  }, [sel?.from, sel?.to, editor, frameRef])

  if (!sel || !coords) return null

  const keep = (e: React.PointerEvent | React.MouseEvent) => e.preventDefault()

  return (
    <div
      ref={menuRef}
      className={`selection-menu${coords.below ? " is-below" : ""}`}
      role="toolbar"
      aria-label="Selection formatting"
      style={{ left: `${coords.left}px`, top: `${coords.top}px` }}
      onPointerDown={keep}
      onMouseDown={keep}
    >
      <button type="button" className={sel.bold ? "is-on" : ""} onClick={() => { editor.chain().focus().toggleBold().run(); tick() }} aria-label="Bold selection"><b>B</b></button>
      <button type="button" className={sel.italic ? "is-on" : ""} onClick={() => { editor.chain().focus().toggleItalic().run(); tick() }} aria-label="Italic selection"><i>I</i></button>
      <button type="button" className={sel.code ? "is-on" : ""} onClick={() => { editor.chain().focus().toggleCode().run(); tick() }} aria-label="Code selection"><code>&lt;/&gt;</code></button>
      <button type="button" className={sel.link ? "is-on" : ""} onClick={onOpenLink} aria-label="Link selection">Link</button>
      <button type="button" onClick={() => { editor.chain().focus().setAlt().run(); tap() }} aria-label="Alt selection">Alt</button>
    </div>
  )
}
