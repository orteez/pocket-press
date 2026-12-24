import type { Editor } from "@tiptap/core"
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react"
import { EDGE, fitColumns } from "./fitMenu.ts"
import { tick } from "./haptics.ts"

export type BlockKind = "paragraph" | "h2" | "h3" | "quote" | "bullets" | "numbers"

export interface BlockOption {
  readonly id: BlockKind | "divider"
  readonly glyph: string
  readonly label: string
  readonly hint: string
}

export const BLOCK_OPTIONS: ReadonlyArray<BlockOption> = [
  { id: "paragraph", glyph: "¶", label: "Paragraph", hint: "Plain text" },
  { id: "h2", glyph: "H2", label: "Heading", hint: "##" },
  { id: "h3", glyph: "H3", label: "Subheading", hint: "###" },
  { id: "quote", glyph: "❝", label: "Quote", hint: ">" },
  { id: "bullets", glyph: "•", label: "Bulleted list", hint: "-" },
  { id: "numbers", glyph: "1.", label: "Numbered list", hint: "1." },
  { id: "divider", glyph: "—", label: "Divider", hint: "---" }
]

export const applyBlockOption = (editor: Editor, id: BlockKind | "divider"): void => {
  if (id === "divider") {
    editor.chain().focus().insertDivider().run()
    return
  }
  if (id === "h2") editor.chain().focus().setBlockType("heading", 2, false).run()
  else if (id === "h3") editor.chain().focus().setBlockType("heading", 3, false).run()
  else if (id === "bullets") editor.chain().focus().setBlockType("list", 2, false).run()
  else if (id === "numbers") editor.chain().focus().setBlockType("list", 2, true).run()
  else editor.chain().focus().setBlockType(id, 2, false).run()
}

/** Explicit block-type and divider picker popover anchored above the editor toolbar. */
export const BlockPicker = ({ open, active, editor, frameRef, onClose, onImage }: {
  open: boolean
  active: BlockKind
  editor: Editor
  frameRef: RefObject<HTMLDivElement | null>
  onClose: () => void
  /** Ask for a picture. Absent when pictures can't be added. */
  onImage?: (() => void) | undefined
}) => {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault()
        onClose()
      }
    }
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement | null
      if (ref.current?.contains(t) || t?.closest('[aria-label="Change block type"]')) return
      onClose()
    }
    window.addEventListener("keydown", onKey)
    document.addEventListener("pointerdown", onPointerDown, true)
    return () => {
      window.removeEventListener("keydown", onKey)
      document.removeEventListener("pointerdown", onPointerDown, true)
    }
  }, [open, onClose])

  // Held above the toolbar by CSS, so only its height is fitted: two columns when one doesn't fit
  // under the top of the frame, scrolling when neither does.
  useLayoutEffect(() => {
    const menu = ref.current
    const frame = frameRef.current
    if (!open || !menu || !frame) return
    const fit = () => {
      const scrolled = menu.scrollTop
      // The bottom edge stays put whatever the height.
      const room = Math.max(0, menu.getBoundingClientRect().bottom - frame.getBoundingClientRect().top - EDGE)
      fitColumns(menu, room)
      menu.style.maxHeight = `${room}px`
      menu.scrollTop = scrolled
    }
    fit()
    // The frame resizes with the keyboard, and the toolbar under the picker as it docks.
    const resized = new ResizeObserver(fit)
    resized.observe(frame)
    const bar = frame.querySelector(".toolbar")
    if (bar) resized.observe(bar)
    return () => resized.disconnect()
  }, [open, frameRef])

  if (!open) return null

  const keep = (e: React.PointerEvent | React.MouseEvent) => e.preventDefault()

  return (
    <div
      ref={ref}
      className="block-picker"
      role="menu"
      aria-label="Block type"
      onPointerDown={keep}
      onMouseDown={keep}
    >
      {BLOCK_OPTIONS.map((opt) => {
        const isCurrent = opt.id === active
        return (
          <button
            key={opt.id}
            type="button"
            role="menuitemradio"
            aria-checked={isCurrent}
            className={`block-picker-item${isCurrent ? " is-active" : ""}`}
            onClick={() => {
              applyBlockOption(editor, opt.id)
              tick()
              onClose()
            }}
          >
            <span className="block-picker-glyph" aria-hidden="true">{opt.glyph}</span>
            <span className="block-picker-label">{opt.label}</span>
            <span className="block-picker-hint" aria-hidden="true">{opt.hint}</span>
          </button>
        )
      })}
      {onImage && (
        <button type="button" role="menuitem" className="block-picker-item" onClick={() => { onImage(); onClose() }}>
          <span className="block-picker-glyph" aria-hidden="true">▣</span>
          <span className="block-picker-label">Picture</span>
        </button>
      )}
    </div>
  )
}
