import { docToBlocks, blocksToDoc, pocketPressExtensions, type TextBlockType } from "@pocketpress/editor"
import type { Block } from "@pocketpress/schema"
import { EditorContent, useEditor, useEditorState } from "@tiptap/react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { AltSheet } from "./AltSheet.tsx"
import { Preview } from "./Preview.tsx"
import { Sheet } from "./Sheet.tsx"
import { clearBlocks, loadBlocks, saveBlocks } from "./storage.ts"
import { useKeyboardInset } from "./useKeyboardInset.ts"
import { VariantSheet } from "./VariantSheet.tsx"

type SheetState =
  | { kind: "none" }
  | { kind: "alt"; altId: string }
  | { kind: "variants"; blockId: string; limit: boolean }

const haptic = () => navigator.vibrate?.(8)
const nextType: Record<TextBlockType, TextBlockType> = { paragraph: "heading", heading: "quote", quote: "paragraph" }
const typeGlyph: Record<TextBlockType, string> = { paragraph: "¶", heading: "H", quote: "❝" }

export const App = () => {
  const [sheet, setSheet] = useState<SheetState>({ kind: "none" })
  const [preview, setPreview] = useState(false)
  const [saved, setSaved] = useState<ReadonlyArray<Block>>(() => loadBlocks())
  const saveTimer = useRef<number | undefined>(undefined)
  const inset = useKeyboardInset()
  const close = useCallback(() => setSheet({ kind: "none" }), [])

  // Callbacks from inside ProseMirror plugins are wired once; route them through a ref.
  const openRef = useRef<{ variants: (pos: number, limit: boolean) => void }>({ variants: () => {} })

  const extensions = useMemo(() => pocketPressExtensions({
    onOpen: (info) => setSheet({ kind: "alt", altId: info.altId }),
    onOpenVariants: (pos) => openRef.current.variants(pos, false),
    onVariantLimit: (pos) => openRef.current.variants(pos, true),
    onVariantChange: haptic,
    placeholder: "Write something…"
  }), [])

  const editor = useEditor({
    extensions,
    content: blocksToDoc(saved),
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    editorProps: { attributes: { autocapitalize: "sentences", spellcheck: "true" } },
    onUpdate: ({ editor }) => {
      // Autosave on every pause; there is no save button.
      window.clearTimeout(saveTimer.current)
      saveTimer.current = window.setTimeout(() => {
        const blocks = docToBlocks(editor.state.doc)
        saveBlocks(blocks)
        setSaved(blocks)
      }, 400)
    }
  })

  openRef.current.variants = (pos, limit) => {
    const id = editor.state.doc.nodeAt(pos)?.attrs.blockId as string | undefined
    if (id) setSheet({ kind: "variants", blockId: id, limit })
  }

  useEffect(() => () => window.clearTimeout(saveTimer.current), [])

  const ui = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      const { $from, empty } = e.state.selection
      const block = $from.depth >= 1 ? $from.node(1) : null
      return {
        bold: e.isActive("bold"),
        italic: e.isActive("italic"),
        hasSelection: !empty && $from.sameParent(e.state.selection.$to),
        blockType: (block?.type.name === "variantBlock" ? block.attrs.blockType : "paragraph") as TextBlockType,
        blockId: (block?.attrs.blockId ?? null) as string | null,
        canUndo: e.can().undo()
      }
    }
  })

  // Toolbar buttons must not steal focus, or iOS drops the keyboard.
  const keep = (e: React.PointerEvent | React.MouseEvent) => e.preventDefault()

  const reset = () => {
    if (!confirm("Reset the demo post? Your edits on this device will be lost.")) return
    clearBlocks()
    const blocks = loadBlocks()
    editor.commands.setContent(blocksToDoc(blocks), { emitUpdate: false })
    setSaved(blocks)
  }

  const togglePreview = () => {
    setSaved(docToBlocks(editor.state.doc))
    setPreview((p) => !p)
  }

  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">PocketPress <small>editor spike</small></span>
        <div className="topbar-actions">
          <button type="button" onClick={togglePreview} aria-pressed={preview}>{preview ? "Edit" : "Preview"}</button>
          <button type="button" onClick={reset}>Reset</button>
        </div>
      </header>

      <main className="page">
        {preview ? <Preview blocks={saved} /> : <EditorContent editor={editor} className="pp-editor" />}
      </main>

      {!preview && (
        <nav className="toolbar" style={{ bottom: inset }} onPointerDown={keep} onMouseDown={keep} aria-label="Formatting">
          <button type="button" className={ui.bold ? "is-on" : ""} onClick={() => editor.chain().focus().toggleBold().run()} aria-label="Bold"><b>B</b></button>
          <button type="button" className={ui.italic ? "is-on" : ""} onClick={() => editor.chain().focus().toggleItalic().run()} aria-label="Italic"><i>I</i></button>
          <button type="button" onClick={() => editor.chain().focus().setBlockType(nextType[ui.blockType]).run()} aria-label="Change block type">
            {typeGlyph[ui.blockType]}
          </button>
          <span className="toolbar-sep" />
          <button type="button" disabled={!ui.hasSelection} onClick={() => { editor.chain().focus().setAlt().run(); haptic() }}>Alt</button>
          <button type="button" onClick={() => { editor.chain().focus().addVariant().run() }}>+ Version</button>
          <button type="button" disabled={!ui.blockId} onClick={() => ui.blockId && setSheet({ kind: "variants", blockId: ui.blockId, limit: false })}>Versions</button>
          <span className="toolbar-sep" />
          <button type="button" disabled={!ui.canUndo} onClick={() => editor.chain().focus().undo().run()} aria-label="Undo">↶</button>
        </nav>
      )}

      <Sheet open={sheet.kind === "alt"} onClose={close} title="Pick a phrase">
        {sheet.kind === "alt" && <AltSheet editor={editor} altId={sheet.altId} onDone={close} />}
      </Sheet>
      <Sheet open={sheet.kind === "variants"} onClose={close} title={sheet.kind === "variants" && sheet.limit ? "Too many versions" : "Versions"}>
        {sheet.kind === "variants" && <VariantSheet editor={editor} blockId={sheet.blockId} limit={sheet.limit} onDone={close} />}
      </Sheet>
    </div>
  )
}
