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
  const [pos, setPos] = useState<{ left: number; top: number; above: boolean } | null>(null)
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

  // Position relative to the fixed `.editor-frame` right below (or above) the caret.
  useLayoutEffect(() => {
    if (!open || !match || !frameRef.current) {
      setPos(null)
      return
    }
    try {
      const coords = editor.view.coordsAtPos(match.to)
      const frame = frameRef.current.getBoundingClientRect()
      const menuW = Math.min(240, frame.width - 24)
      const left = Math.max(12, Math.min(coords.left - frame.left, frame.width - menuW - 12))
      const spaceBelow = frame.bottom - 56 - coords.bottom
      const above = spaceBelow < 220 && coords.top - frame.top > 180
      const top = above ? Math.max(52, coords.top - frame.top - 8) : coords.bottom - frame.top + 6
      setPos({ left, top, above })
    } catch {
      setPos(null)
    }
  }, [open, match?.to, items.length, editor, frameRef])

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

  if (!open || !pos) return null

  const keep = (e: React.PointerEvent | React.MouseEvent) => e.preventDefault()

  return (
    <div
      ref={menuRef}
      className={`slash-menu${pos.above ? " is-above" : ""}`}
      role="listbox"
      aria-label="Insert block"
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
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
          onMouseEnter={() => setSelected(i)}
          onClick={() => run(cmd)}
        >
          <span className="slash-glyph" aria-hidden="true">{cmd.glyph}</span>
          <span className="slash-label">{cmd.label}</span>
        </button>
      ))}
    </div>
  )
}
