import { docToBlocks, blocksToDoc, pocketPressExtensions, type TextBlockType } from "@pocketpress/editor"
import { excerptOf, type Block } from "@pocketpress/schema"
import { EditorContent, useEditor, useEditorState } from "@tiptap/react"
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { api } from "./api.ts"
import { AltSheet } from "./AltSheet.tsx"
import { Preview } from "./Preview.tsx"
import { Sheet } from "./Sheet.tsx"
import { emptyParagraph, forgetPost, deleteConfirmed, loadBlocks, localPost, saveBlocks, saveLocalPost } from "./storage.ts"
import { Syncer, type SyncStatus } from "./sync.ts"
import { StatusBanner } from "./StatusBanner.tsx"
import { useKeyboardInset } from "./useKeyboardInset.ts"
import { VariantSheet } from "./VariantSheet.tsx"

type SheetState =
  | { kind: "none" }
  | { kind: "alt"; altId: string }
  | { kind: "variants"; blockId: string; limit: boolean }

const haptic = () => navigator.vibrate?.(8)
const nextType: Record<TextBlockType, TextBlockType> = { paragraph: "heading", heading: "quote", quote: "paragraph" }
const typeGlyph: Record<TextBlockType, string> = { paragraph: "¶", heading: "H", quote: "❝" }

export const EditorScreen = ({ postId, onBack }: { postId: string; onBack: () => void }) => {
  const [sheet, setSheet] = useState<SheetState>({ kind: "none" })
  const [preview, setPreview] = useState(false)
  // No copy on this device (opened from the list or a link): show an empty block until the server's arrives.
  const [local] = useState(() => loadBlocks(postId))
  const [placeholder] = useState(() => [emptyParagraph()])
  const [saved, setSaved] = useState<ReadonlyArray<Block>>(() => local ?? placeholder)
  // Without a device copy, wait for the server's before allowing edits (they'd be overwritten).
  const [loading, setLoading] = useState(local === null)
  const [title, setTitleState] = useState(() => localPost(postId)?.title ?? "")
  const titleRef = useRef(title)
  const titleEl = useRef<HTMLTextAreaElement>(null)
  const setTitle = (t: string) => {
    titleRef.current = t
    setTitleState(t)
  }
  const [sync, setSync] = useState<SyncStatus>({ connection: "connecting", storage: null, pending: false })
  const syncer = useRef<Syncer | null>(null)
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
    onUpdate: () => scheduleSave()
  })

  // Autosave on every pause; there is no save button.
  const dirty = useRef(false)
  const saveNow = () => {
    window.clearTimeout(saveTimer.current)
    dirty.current = false
    const blocks = docToBlocks(editor.state.doc)
    saveBlocks(postId, blocks)
    saveLocalPost({ postId, title: titleRef.current, excerpt: excerptOf(blocks), updatedAt: new Date().toISOString() })
    setSaved(blocks)
    void syncer.current?.flush()
  }
  const scheduleSave = () => {
    dirty.current = true
    window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(saveNow, 600)
  }

  openRef.current.variants = (pos, limit) => {
    const id = editor.state.doc.nodeAt(pos)?.attrs.blockId as string | undefined
    if (id) setSheet({ kind: "variants", blockId: id, limit })
  }

  useEffect(() => () => window.clearTimeout(saveTimer.current), [])

  useEffect(() => {
    const s = new Syncer(postId, editor, setSync, local !== null, {
      get: () => titleRef.current,
      set: (t) => setTitle(t)
    })
    syncer.current = s
    void s.start().then(() => {
      setLoading(false)
      const blocks = docToBlocks(editor.state.doc)
      setSaved(blocks)
      // Keep the device's list entry in step with what was just loaded, without bumping its date.
      const known = localPost(postId)
      saveBlocks(postId, blocks)
      saveLocalPost({
        postId, title: titleRef.current, excerpt: excerptOf(blocks),
        updatedAt: s.remoteUpdatedAt ?? known?.updatedAt ?? new Date().toISOString()
      })
    })
    return () => {
      s.dispose()
      syncer.current = null
    }
  }, [postId, editor, local])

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

  useEffect(() => {
    editor.setEditable(!loading)
  }, [editor, loading])

  // Titles wrap; grow the field to fit.
  useLayoutEffect(() => {
    const el = titleEl.current
    if (!el) return
    el.style.height = "auto"
    el.style.height = `${el.scrollHeight}px`
  }, [title, preview])

  const back = () => {
    if (dirty.current) saveNow()
    const blocks = docToBlocks(editor.state.doc)
    if (!titleRef.current.trim() && !excerptOf(blocks)) {
      // Nothing was written: don't leave an empty "Untitled" behind.
      forgetPost(postId)
      void api.removePost(postId).then(() => deleteConfirmed(postId), () => {})
    }
    onBack()
  }

  const togglePreview = () => {
    setSaved(docToBlocks(editor.state.doc))
    setPreview((p) => !p)
  }

  return (
    <div className="app">
      <div className="chrome">
      <header className="topbar">
        <button type="button" className="back-btn" onClick={back}>‹ Posts</button>
        <div className="topbar-actions">
          <span className={`sync-dot is-${sync.connection}${sync.pending ? " is-pending" : ""}`}
            title={sync.connection === "online" ? (sync.pending ? "Syncing…" : "Synced") : sync.connection === "offline" ? "Offline: saved on this device" : "Connecting…"} />
          <button type="button" onClick={togglePreview} aria-pressed={preview}>{preview ? "Edit" : "Preview"}</button>
        </div>
      </header>
      <StatusBanner status={sync} />
      </div>

      <main className="page">
        {preview ? <Preview title={title} blocks={saved} /> : (
          <>
            {loading && <p className="loading-note">Loading…</p>}
            <textarea ref={titleEl} className="title-input" rows={1} placeholder="Title" value={title} readOnly={loading}
              aria-label="Post title" enterKeyHint="next" autoCapitalize="words"
              onChange={(e) => { setTitle(e.target.value.replace(/\n/g, " ")); scheduleSave() }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault()
                  editor.commands.focus("start")
                }
              }} />
            <EditorContent editor={editor} className="pp-editor" />
          </>
        )}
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
