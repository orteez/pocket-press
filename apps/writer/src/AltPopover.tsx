import type { Editor } from "@tiptap/core"
import { findAlt } from "@pocketpress/editor"
import { useEditorState } from "@tiptap/react"
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react"
import { tap, tick } from "./haptics.ts"

/**
 * Lightweight inline chip popover for an `alt` phrase.
 * Anchors near the tapped phrase inside `.editor-frame` without stealing focus on open,
 * so the mobile on-screen keyboard stays steady instead of bouncing.
 */
export const AltPopover = ({ editor, altId, frameRef, onDone }: {
  editor: Editor
  altId: string
  frameRef: RefObject<HTMLDivElement | null>
  onDone: () => void
}) => {
  const [draft, setDraft] = useState("")
  const popRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number; above: boolean } | null>(null)

  // Follow the document, so an added or removed option updates immediately.
  const info = useEditorState({ editor, selector: ({ editor: e }) => findAlt(e.state.doc, altId) })

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault()
        onDone()
        editor.commands.focus(undefined, { scrollIntoView: false })
      }
    }
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null
      if (popRef.current?.contains(target)) return
      if (target?.closest?.(".pp-alt")) return
      onDone()
    }
    window.addEventListener("keydown", onKey)
    document.addEventListener("pointerdown", onPointerDown, true)
    return () => {
      window.removeEventListener("keydown", onKey)
      document.removeEventListener("pointerdown", onPointerDown, true)
    }
  }, [editor, onDone])

  useLayoutEffect(() => {
    if (!info || !frameRef.current) {
      setPos(null)
      return
    }
    const frame = frameRef.current.getBoundingClientRect()
    const spanEl = frameRef.current.querySelector<HTMLElement>(`.pp-alt[data-alt-id="${CSS.escape(altId)}"]`)
    const rect = spanEl?.getBoundingClientRect()
    const popW = Math.min(340, frame.width - 20)
    const popH = popRef.current?.offsetHeight ?? 170
    if (!rect || rect.width === 0) {
      setPos({ left: Math.max(10, (frame.width - popW) / 2), top: Math.max(56, frame.height - popH - 64), above: false })
      return
    }
    const idealLeft = rect.left - frame.left + rect.width / 2 - popW / 2
    const left = Math.max(10, Math.min(idealLeft, frame.width - popW - 10))
    const toolbarH = frameRef.current.querySelector(".toolbar")?.getBoundingClientRect().height ?? 52
    const spaceBelow = frame.bottom - toolbarH - rect.bottom - 10
    const spaceAbove = rect.top - frame.top - 56
    const above = spaceBelow < popH && spaceAbove > spaceBelow
    const top = above
      ? Math.max(52, rect.top - frame.top - 8)
      : Math.min(rect.bottom - frame.top + 8, frame.height - toolbarH - popH - 8)
    setPos({ left, top, above })
  }, [info?.from, info?.to, info?.options.length, altId, frameRef])

  if (!info) return null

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

  // Keep clicks on chips/buttons from stealing editor focus (so the mobile keyboard doesn't bounce),
  // while still letting the writer tap into the input field to type a new alternative.
  const keep = (e: React.PointerEvent | React.MouseEvent) => {
    if ((e.target as HTMLElement).tagName !== "INPUT") e.preventDefault()
  }

  return (
    <div
      ref={popRef}
      className={`alt-popover${pos?.above ? " is-above" : ""}`}
      role="dialog"
      aria-label="Pick a phrase"
      style={pos ? { left: `${pos.left}px`, top: `${pos.top}px` } : { visibility: "hidden" }}
      onPointerDown={keep}
      onMouseDown={keep}
    >
      <div className="alt-popover-head">
        <span className="alt-popover-title">Pick a phrase</span>
        <button type="button" className="alt-popover-close" aria-label="Close phrase picker" onClick={onDone}>×</button>
      </div>
      <div className="chips">
        {info.options.map((o, i) => (
          <span key={`${i}-${o}`} className={`chip${i === info.activeIndex ? " is-active" : ""}`}>
            <button type="button" className="chip-main" onClick={() => choose(i)}>{o}</button>
            {info.options.length > 1 && (
              <button
                type="button"
                className="chip-x"
                aria-label={`Remove “${o}”`}
                onClick={() => editor.commands.removeAltOption(altId, i)}
              >×</button>
            )}
          </span>
        ))}
      </div>
      <form className="add-row" onSubmit={(e) => { e.preventDefault(); add() }}>
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Another way to say it…"
          autoCapitalize="off"
          enterKeyHint="done"
        />
        <button type="submit" disabled={!draft.trim()}>Add</button>
      </form>
      <button
        type="button"
        className="link-btn alt-keep-btn"
        onClick={() => {
          editor.chain().unsetAlt(altId).focus(undefined, { scrollIntoView: false }).run()
          onDone()
        }}
      >
        Keep “{info.options[info.activeIndex]}”, drop the rest
      </button>
    </div>
  )
}
