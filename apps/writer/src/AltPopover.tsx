import type { Editor } from "@tiptap/core"
import { findAlt, pendingAltKey } from "@pocketpress/editor"
import { newId } from "@pocketpress/editor/ids"
import { useEditorState } from "@tiptap/react"
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react"
import { tap, tick } from "./haptics.ts"

/**
 * Lightweight inline chip popover for an `alt` phrase.
 * Anchors near the tapped phrase inside `.editor-frame` without stealing focus on open,
 * so the mobile on-screen keyboard stays steady instead of bouncing.
 *
 * With no `altId` it's for a phrase that has no alternative yet (`startAlt`): just the field,
 * focused at once, which keeps the keyboard up.
 */
export const AltPopover = ({ editor, altId, frameRef, onAdded, onDone }: {
  editor: Editor
  altId: string | null
  frameRef: RefObject<HTMLDivElement | null>
  onAdded: (altId: string) => void
  onDone: () => void
}) => {
  const [draft, setDraft] = useState("")
  const draftRef = useRef(draft)
  draftRef.current = draft
  const popRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number; above: boolean } | null>(null)
  const anchor = altId === null ? ".pp-alt-pending" : `.pp-alt[data-alt-id="${CSS.escape(altId)}"]`

  // Follow the document, so an added or removed option updates immediately.
  const info = useEditorState({ editor, selector: ({ editor: e }) => (altId === null ? null : findAlt(e.state.doc, altId)) })
  const pending = useEditorState({ editor, selector: ({ editor: e }) => (altId === null ? pendingAltKey.getState(e.state) ?? null : null) })

  /** Back to writing: if the popover's field has the keyboard, hand it to the text (caret after the phrase). */
  const refocus = () => {
    if (popRef.current?.contains(document.activeElement)) editor.view.focus()
  }
  const close = () => {
    refocus()
    if (altId === null) editor.commands.cancelAlt()
    onDone()
  }
  const closeRef = useRef(close)
  closeRef.current = close

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault()
        closeRef.current()
        editor.commands.focus(undefined, { scrollIntoView: false })
      }
    }
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null
      if (popRef.current?.contains(target)) return
      if (target?.closest?.(altId === null ? ".pp-alt-pending" : ".pp-alt")) return
      // Typed but never added, then tapped away: keep the words as an alternative, leaving the text as it was.
      if (altId === null) editor.commands.commitAlt(newId("alt_"), draftRef.current, false)
      // The toolbar doesn't take focus, so without this the keyboard would drop with the field.
      if (target?.closest?.(".toolbar")) refocus()
      if (altId === null) editor.commands.cancelAlt()
      onDone()
    }
    window.addEventListener("keydown", onKey)
    document.addEventListener("pointerdown", onPointerDown, true)
    return () => {
      window.removeEventListener("keydown", onKey)
      document.removeEventListener("pointerdown", onPointerDown, true)
    }
  }, [editor, altId, onDone])

  const place = () => {
    if ((altId === null ? !pending : !info) || !frameRef.current) {
      setPos(null)
      return
    }
    const frame = frameRef.current.getBoundingClientRect()
    const spanEl = frameRef.current.querySelector<HTMLElement>(anchor)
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
  }
  const placeRef = useRef(place)
  placeRef.current = place

  useLayoutEffect(() => placeRef.current(), [info?.from, info?.to, info?.options.length, pending?.from, pending?.to, altId, frameRef])

  // The keyboard opening or closing resizes the frame: keep the phrase in sight and stay beside it.
  useEffect(() => {
    const frame = frameRef.current
    if (!frame) return
    let height = frame.clientHeight
    const watch = new ResizeObserver(() => {
      if (frame.clientHeight === height) return
      height = frame.clientHeight
      frame.querySelector(anchor)?.scrollIntoView({ block: "nearest" })
      placeRef.current()
    })
    watch.observe(frame)
    return () => watch.disconnect()
  }, [anchor, frameRef])

  // In the tap that asked for it (the caller flushes this render), or iOS won't give the field the keyboard.
  const shown = pos !== null
  useLayoutEffect(() => {
    if (shown && altId === null) inputRef.current?.focus({ preventScroll: true })
  }, [shown])

  // The phrase is gone (a sync rewrote it): there is nothing to add to.
  const gone = altId === null && !pending
  useEffect(() => {
    if (gone) onDone()
  }, [gone, onDone])

  if (altId === null ? !pending : !info) return null

  const choose = (i: number) => {
    editor.chain().chooseAltOption(altId!, i).focus(undefined, { scrollIntoView: false }).run()
    tick()
    onDone()
  }

  const add = () => {
    if (altId === null) {
      const id = newId("alt_")
      if (!editor.commands.commitAlt(id, draft)) return
      onAdded(id)
    } else if (!editor.commands.addAltOption(altId, draft)) return
    setDraft("")
    tap()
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
        <span className="alt-popover-title">{pending ? `Instead of “${pending.text.trim()}”` : "Pick a phrase"}</span>
        <button type="button" className="alt-popover-close" aria-label="Close phrase picker" onClick={close}>×</button>
      </div>
      {info && (
        <div className="chips">
          {info.options.map((o, i) => (
            <span key={`${i}-${o}`} className={`chip${i === info.activeIndex ? " is-active" : ""}`}>
              <button type="button" className="chip-main" onClick={() => choose(i)}>{o}</button>
              {info.options.length > 1 && (
                <button
                  type="button"
                  className="chip-x"
                  aria-label={`Remove “${o}”`}
                  onClick={() => editor.commands.removeAltOption(info.altId, i)}
                >×</button>
              )}
            </span>
          ))}
        </div>
      )}
      <form className="add-row" onSubmit={(e) => { e.preventDefault(); add() }}>
        <input
          ref={inputRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          // A disabled submit button swallows Enter, so "done" on an empty field is handled here.
          onKeyDown={(e) => {
            if (e.key === "Enter" && !draft.trim()) {
              e.preventDefault()
              close()
            }
          }}
          placeholder="Another way to say it…"
          aria-label="Another way to say it"
          autoCapitalize="off"
          enterKeyHint="done"
        />
        <button type="submit" disabled={!draft.trim()}>Add</button>
      </form>
      {info && (
        <button
          type="button"
          className="link-btn alt-keep-btn"
          onClick={() => {
            editor.chain().unsetAlt(info.altId).focus(undefined, { scrollIntoView: false }).run()
            onDone()
          }}
        >
          Keep “{info.options[info.activeIndex]}”, drop the rest
        </button>
      )}
    </div>
  )
}
