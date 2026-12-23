import type { Editor } from "@tiptap/core"
import { useEditorState } from "@tiptap/react"
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react"
import { applyBlockOption, type BlockKind } from "./BlockPicker.tsx"
import { tick } from "./haptics.ts"

interface SlashCommand {
  readonly id: BlockKind | "divider" | "version" | "picture"
  readonly glyph: string
  readonly label: string
  readonly keywords: string
}

const COMMANDS: ReadonlyArray<SlashCommand> = [
  { id: "h2", glyph: "H2", label: "Heading", keywords: "heading h2 title section" },
  { id: "h3", glyph: "H3", label: "Subheading", keywords: "subheading h3 small" },
  { id: "quote", glyph: "❝", label: "Quote", keywords: "quote blockquote pullquote" },
  { id: "bullets", glyph: "•", label: "Bulleted list", keywords: "bullet list ul unordered" },
  { id: "numbers", glyph: "1.", label: "Numbered list", keywords: "number ordered list ol" },
  { id: "divider", glyph: "—", label: "Divider", keywords: "divider hr line rule break" },
  { id: "picture", glyph: "▣", label: "Picture", keywords: "picture image photo" },
  { id: "version", glyph: "+", label: "New version", keywords: "version variant copy draft" }
]

interface SlashMatch {
  readonly blockId: string
  readonly from: number
  readonly to: number
  readonly query: string
}

/** Between the menu and the caret, and between the menu and the edge of the space it has. */
const GAP = 6
const EDGE = 4

/**
 * Slash command menu triggered by typing `/` at the start of an empty paragraph.
 * Filters live, supports ArrowUp/ArrowDown/Enter/Tab/Escape, and works by touch too.
 */
export const SlashMenu = ({ editor, frameRef, disabled, onImage }: {
  editor: Editor
  frameRef: RefObject<HTMLDivElement | null>
  disabled: boolean
  onImage?: (() => void) | undefined
}) => {
  const [selected, setSelected] = useState(0)
  const [dismissedBlock, setDismissedBlock] = useState<string | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  const match: SlashMatch | null = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      if (disabled || !e.isEditable) return null
      const { selection } = e.state
      if (!selection.empty) return null
      const { $from } = selection
      const block = $from.parent
      if (block.type.name !== "variantBlock" || block.attrs.blockType !== "paragraph") return null
      const text = block.textContent
      // Trigger only when the paragraph itself is `/query` (no spaces) with caret at the end.
      if (!text.startsWith("/") || text.length > 20 || /\s/.test(text)) return null
      if ($from.parentOffset !== block.content.size) return null
      return {
        blockId: String(block.attrs.blockId ?? ""),
        from: $from.start(),
        to: $from.pos,
        query: text.slice(1).toLowerCase()
      }
    }
  })

  // Reset dismissal once the user leaves the `/` command or edits another block.
  useEffect(() => {
    if (!match && dismissedBlock !== null) setDismissedBlock(null)
  }, [match, dismissedBlock])

  const items = useMemo(() => {
    if (!match) return []
    const q = match.query
    const offered = onImage ? COMMANDS : COMMANDS.filter((c) => c.id !== "picture")
    if (!q) return offered
    return offered.filter((c) => c.label.toLowerCase().includes(q) || c.keywords.includes(q))
  }, [match, onImage !== undefined])

  const open = match !== null && match.blockId !== dismissedBlock && items.length > 0

  useEffect(() => {
    setSelected(0)
  }, [match?.query, open])

  const run = (cmd: SlashCommand) => {
    if (!match) return
    editor.chain().focus().deleteRange({ from: match.from, to: match.to }).run()
    if (cmd.id === "version") editor.chain().focus().addVariant().run()
    else if (cmd.id === "picture") onImage?.()
    else applyBlockOption(editor, cmd.id)
    tick()
  }

  // Placed in the fixed `.editor-frame`, on whichever side of the caret holds it. Too short for one
  // column, it takes two; still too short, it scrolls. Every item has to stay reachable with the
  // keyboard up, so this follows the frame and the text as they move.
  useLayoutEffect(() => {
    const menu = menuRef.current
    const frame = frameRef.current
    if (!open || !match || !menu || !frame) return
    const place = () => {
      let caret: { left: number; top: number; bottom: number }
      try {
        caret = editor.view.coordsAtPos(match.to)
      } catch {
        return
      }
      const box = frame.getBoundingClientRect()
      const bar = frame.querySelector(".toolbar")?.getBoundingClientRect()
      const above = caret.top - box.top - GAP - EDGE
      const below = (bar?.top ?? box.bottom) - caret.bottom - GAP - EDGE
      const scrolled = menu.scrollTop
      menu.style.maxHeight = ""
      delete menu.dataset.columns
      if (menu.offsetHeight > Math.max(above, below)) {
        menu.dataset.columns = "2"
        menu.style.setProperty("--slash-rows", String(Math.ceil(items.length / 2)))
      }
      const natural = menu.offsetHeight
      const up = natural > below && above > below
      const room = Math.max(0, up ? above : below)
      menu.style.maxHeight = `${room}px`
      menu.style.top = `${up ? caret.top - box.top - GAP - Math.min(natural, room) : caret.bottom - box.top + GAP}px`
      menu.style.left = `${Math.max(12, Math.min(caret.left - box.left, box.width - menu.offsetWidth - 12))}px`
      menu.scrollTop = scrolled
    }
    place()
    // The frame resizes with the keyboard; the caret moves when the text behind the menu scrolls.
    const resized = new ResizeObserver(place)
    resized.observe(frame)
    const onScroll = (e: Event) => {
      if (e.target !== menu) place()
    }
    frame.addEventListener("scroll", onScroll, true)
    return () => {
      resized.disconnect()
      frame.removeEventListener("scroll", onScroll, true)
    }
  }, [open, match?.to, items.length, editor, frameRef])

  // Arrowing through a scrolling menu keeps the choice in sight. Not `scrollIntoView`, which
  // would also scroll the frame.
  useLayoutEffect(() => {
    const menu = menuRef.current
    const item = menu?.children[selected]
    if (!menu || !(item instanceof HTMLElement)) return
    if (item.offsetTop < menu.scrollTop) menu.scrollTop = item.offsetTop
    else if (item.offsetTop + item.offsetHeight > menu.scrollTop + menu.clientHeight) {
      menu.scrollTop = item.offsetTop + item.offsetHeight - menu.clientHeight
    }
  }, [selected])

  useEffect(() => {
    if (!open || !match) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowDown") {
        e.preventDefault()
        e.stopPropagation()
        setSelected((i) => (i + 1) % items.length)
      } else if (e.key === "ArrowUp") {
        e.preventDefault()
        e.stopPropagation()
        setSelected((i) => (i - 1 + items.length) % items.length)
      } else if (e.key === "Enter" || e.key === "Tab") {
        const chosen = items[selected] ?? items[0]
        if (!chosen) return
        e.preventDefault()
        e.stopPropagation()
        run(chosen)
      } else if (e.key === "Escape") {
        e.preventDefault()
        e.stopPropagation()
        setDismissedBlock(match.blockId)
      }
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [open, match, items, selected])

  if (!open) return null

  const keep = (e: React.PointerEvent | React.MouseEvent) => e.preventDefault()

  return (
    <div
      ref={menuRef}
      className="slash-menu"
      role="listbox"
      aria-label="Insert block"
      onPointerDown={keep}
      onMouseDown={keep}
    >
      {items.map((cmd, i) => (
        <button
          key={cmd.id}
          type="button"
          role="option"
          aria-selected={i === selected}
          className={`slash-item${i === selected ? " is-selected" : ""}`}
          // Move, not enter: scrolling slides items under a resting pointer, which mustn't take the choice.
          onMouseMove={() => setSelected(i)}
          onClick={() => run(cmd)}
        >
          <span className="slash-glyph" aria-hidden="true">{cmd.glyph}</span>
          <span className="slash-label">{cmd.label}</span>
        </button>
      ))}
    </div>
  )
}
