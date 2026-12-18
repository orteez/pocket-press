import { docToBlocks, blocksToDoc, pocketPressExtensions, type TextBlockType } from "@pocketpress/editor"
import { DEFAULT_THEME, excerptOf, MAX_TITLE_LENGTH, sameTags, type Block, type ThemeId } from "@pocketpress/schema"
import { EditorContent, useEditor, useEditorState } from "@tiptap/react"
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { useAccount, useEngineStatus } from "./account.tsx"
import { ErrorBoundary } from "./ErrorBoundary.tsx"
import { AltSheet } from "./AltSheet.tsx"
import { applyBlocks, FROM_STORE } from "./applyBlocks.ts"
import { api } from "./api.ts"
import { isQuotaError, postProblem } from "./local/resilience.ts"
import { hasUnsyncedChanges, sameBlocks, type PostRecord } from "./local/store.ts"
import { Preview } from "./Preview.tsx"
import { LinkSheet } from "./LinkSheet.tsx"
import { PublishSheet } from "./PublishSheet.tsx"
import { TagsField } from "./TagsField.tsx"
import { Sheet } from "./Sheet.tsx"
import { success, tap, tick } from "./haptics.ts"
import { StatusBanner } from "./StatusBanner.tsx"
import { useViewportFrame } from "./useKeyboardInset.ts"
import { VariantSheet } from "./VariantSheet.tsx"

type SheetState =
  | { kind: "none" }
  | { kind: "alt"; altId: string }
  | { kind: "variants"; blockId: string; limit: boolean }
  | { kind: "publish" }
  | { kind: "link" }

/** What the block-type button cycles through. Lists come in two kinds. */
type Kind = "paragraph" | "heading" | "quote" | "bullets" | "numbers"
const nextKind: Record<Kind, Kind> = { paragraph: "heading", heading: "quote", quote: "bullets", bullets: "numbers", numbers: "paragraph" }
const kindGlyph: Record<Kind, string> = { paragraph: "¶", heading: "H", quote: "❝", bullets: "•", numbers: "1." }
const kindOf = (type: TextBlockType, ordered: boolean): Kind => (type === "list" ? (ordered ? "numbers" : "bullets") : type)
const setKind = (editor: { chain: () => { focus: () => { setBlockType: (t: TextBlockType, level?: number, ordered?: boolean) => { run: () => boolean } } } }, kind: Kind) =>
  kind === "bullets" ? editor.chain().focus().setBlockType("list", 2, false).run()
  : kind === "numbers" ? editor.chain().focus().setBlockType("list", 2, true).run()
  : editor.chain().focus().setBlockType(kind).run()

type Load = { kind: "loading" } | { kind: "ready"; record: PostRecord } | { kind: "missing"; offline: boolean }

/** Finds the post on this device, or fetches it, then shows the editor. */
export const EditorScreen = ({ postId, onBack }: { postId: string; onBack: () => void }) => {
  const { engine } = useAccount()
  const [load, setLoad] = useState<Load>({ kind: "loading" })
  useEffect(() => {
    let cancelled = false
    engine.ensurePost(postId).then(
      (record) => !cancelled && setLoad(record ? { kind: "ready", record } : { kind: "missing", offline: false }),
      () => !cancelled && setLoad({ kind: "missing", offline: true })
    )
    return () => {
      cancelled = true
    }
  }, [engine, postId])

  if (load.kind === "ready") {
    const problem = postProblem(load.record)
    return problem === null
      ? <ErrorBoundary resetKey={postId} onBack={onBack} extra={<DeleteBroken postId={postId} onBack={onBack} />}><PostEditor record={load.record} onBack={onBack} /></ErrorBoundary>
      : <CantShow postId={postId} reason={problem} onBack={onBack} />
  }
  return (
    <div className="app">
      <div className="chrome">
        <header className="topbar">
          <button type="button" className="back-btn" onClick={onBack}>‹ Posts</button>
        </header>
      </div>
      <main className="page">
        <p className="loading-note">
          {load.kind === "loading"
            ? "Loading…"
            : load.offline
            ? "This post isn't on this device yet. Connect to the internet to open it."
            : "This post doesn't exist, or it was deleted."}
        </p>
      </main>
    </div>
  )
}

/** Throw away a post that can't be opened (here, and on the server at the next sync). */
const DeleteBroken = ({ postId, onBack }: { postId: string; onBack: () => void }) => {
  const { store, engine, ghost } = useAccount()
  if (ghost) return null
  return (
    <button type="button" className="link-btn is-danger" onClick={() => void store.remove(postId).then(() => { engine.kick(); onBack() })}>Delete this post</button>
  )
}

/** A post too big or too damaged to open: say so, and offer the way back and the way out. */
const CantShow = ({ postId, reason, onBack }: { postId: string; reason: string; onBack: () => void }) => (
  <div className="app">
    <div className="chrome"><header className="topbar"><button type="button" className="back-btn" onClick={onBack}>‹ Posts</button></header></div>
    <main className="page">
      <p className="loading-note" role="alert">This post can't be shown: {reason}. The rest of your posts are fine.</p>
      <div className="cant-show-actions"><DeleteBroken postId={postId} onBack={onBack} /></div>
    </main>
  </div>
)

/** The most one paste can bring in; a 5 MB paste would freeze the page. */
const MAX_PASTE_CHARS = 200_000

const PostEditor = ({ record, onBack }: { record: PostRecord; onBack: () => void }) => {
  const { postId } = record
  const { store, engine, email, ghost } = useAccount()
  const sync = useEngineStatus()
  const [sheet, setSheet] = useState<SheetState>({ kind: "none" })
  /** Something the writer should know: a paste was cut short, or the device is out of storage. */
  const [notice, setNotice] = useState<string | null>(null)
  const [preview, setPreview] = useState(false)
  const [saved, setSaved] = useState<ReadonlyArray<Block>>(record.blocks)
  const [title, setTitleState] = useState(record.title)
  const [tags, setTagsRaw] = useState<ReadonlyArray<string>>(record.tags ?? [])
  const tagsRef = useRef(tags)
  const setTagsState = (t: ReadonlyArray<string>) => {
    tagsRef.current = t
    setTagsRaw(t)
  }
  /** Theme the preview shows: the post's own, else the blog's, once known. */
  const [theme, setTheme] = useState<{ id: ThemeId; chosen: boolean }>({ id: DEFAULT_THEME, chosen: false })
  const [blogTitle, setBlogTitle] = useState("Your blog")
  const titleRef = useRef(title)
  const titleEl = useRef<HTMLTextAreaElement>(null)
  const setTitle = (t: string) => {
    titleRef.current = t
    setTitleState(t)
  }
  /** The store's record as this editor last saw it: the base for merging edits. */
  const base = useRef<{ title: string; blocks: ReadonlyArray<Block> }>({ title: record.title, blocks: record.blocks })
  const saveTimer = useRef<number | undefined>(undefined)
  /** Edits not yet written to the store. */
  const dirty = useRef(false)
  const frameRef = useRef<HTMLDivElement>(null)
  const keyboardUp = useViewportFrame(frameRef)
  const close = useCallback(() => setSheet({ kind: "none" }), [])

  // Callbacks from inside ProseMirror plugins are wired once; route them through a ref.
  const openRef = useRef<{ variants: (pos: number, limit: boolean) => void }>({ variants: () => {} })

  const extensions = useMemo(() => pocketPressExtensions({
    onOpen: (info) => setSheet({ kind: "alt", altId: info.altId }),
    onOpenVariants: (pos) => openRef.current.variants(pos, false),
    onVariantLimit: (pos) => openRef.current.variants(pos, true),
    onVariantChange: tick,
    placeholder: "Write something…"
  }), [])

  const editor = useEditor({
    extensions,
    content: blocksToDoc(record.blocks),
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    // God mode only looks.
    editable: !ghost,
    editorProps: {
      attributes: { autocapitalize: "sentences", spellcheck: "true" },
      handlePaste: (view, event) => {
        if (ghost) return true
        const text = event.clipboardData?.getData("text/plain") ?? ""
        if (text.length <= MAX_PASTE_CHARS) return false
        // Too much for one paste: take the start, as plain text, in pieces no block can choke on.
        event.preventDefault()
        setNotice(`That paste was ${text.length.toLocaleString()} characters. Only the first ${MAX_PASTE_CHARS.toLocaleString()} were added.`)
        view.pasteText(text.slice(0, MAX_PASTE_CHARS).replace(/([^\n]{50000})(?=[^\n])/g, "$1\n"))
        return true
      }
    },
    onUpdate: ({ transaction }) => {
      // Changes synced in from elsewhere aren't edits.
      if (!transaction.getMeta(FROM_STORE)) scheduleSave()
      scheduleWords()
    }
  })

  /** Show what's in the store, if it differs from the editor (a sync landed, or a merge). */
  const show = (r: { title: string; tags?: ReadonlyArray<string> | undefined; blocks: ReadonlyArray<Block> }, withTags = true) => {
    base.current = { title: r.title, blocks: r.blocks }
    applyBlocks(editor, r.blocks)
    if (r.title !== titleRef.current) setTitle(r.title)
    if (withTags) setTagsState(r.tags ?? [])
    setSaved(r.blocks)
  }

  // Autosave on every pause; there is no save button. The store merges with anything that
  // synced in meanwhile, and the sync engine takes it from there.
  const saveNow = async () => {
    window.clearTimeout(saveTimer.current)
    dirty.current = false
    const blocks = docToBlocks(editor.state.doc)
    let stored: Awaited<ReturnType<typeof store.saveEdit>>
    try {
      stored = await store.saveEdit(postId, titleRef.current, blocks, base.current)
    } catch (error) {
      // Not saved (storage full, or the database is gone): the text is still on screen. Say so, and try again soon.
      dirty.current = true
      setNotice(isQuotaError(error)
        ? "This device is out of storage, so your changes can't be saved. Your text is still here: free up some space, or copy it somewhere safe."
        : "Couldn't save on this device just now. Your text is still here; trying again.")
      window.clearTimeout(saveTimer.current)
      saveTimer.current = window.setTimeout(() => void saveNow(), 5000)
      return
    }
    setNotice((n) => (n?.includes("save") ? null : n))
    if (!stored) return
    if (dirty.current) {
      // Typed again while saving: next save merges against what was just stored.
      base.current = { title: stored.title, blocks: stored.blocks }
    } else {
      // An edit save doesn't touch tags; a tag added while it was in flight is newer than `stored`.
      show(stored, false)
    }
    engine.kick()
  }
  const scheduleSave = () => {
    dirty.current = true
    window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => void saveNow(), 600)
  }

  // Take in changes other devices and assistants made, as they sync in.
  useEffect(
    () =>
      store.subscribe((ids) => {
        if (!ids.includes(postId)) return
        void store.get(postId).then((r) => {
          if (!r || dirty.current) return // the pending save will merge with it
          if (r.title === base.current.title && sameBlocks(r.blocks, base.current.blocks) && sameTags(r.tags, tagsRef.current)) return
          show(r)
        })
      }),
    [store, postId, editor]
  )

  openRef.current.variants = (pos, limit) => {
    const id = editor.state.doc.nodeAt(pos)?.attrs.blockId as string | undefined
    if (id) setSheet({ kind: "variants", blockId: id, limit })
  }

  // Leaving the editor some other way than the back button (the browser's back, a link):
  // write pending edits instead of dropping them with the timer. useEditor destroys the
  // editor after this runs, so its document is still there to read.
  useEffect(() => () => {
    window.clearTimeout(saveTimer.current)
    if (!dirty.current || editor.isDestroyed) return
    dirty.current = false
    const blocks = docToBlocks(editor.state.doc)
    void store.saveEdit(postId, titleRef.current, blocks, base.current).then(() => engine.kick())
  }, [])

  // Leaving the app: write pending edits now, not in 600 ms. pagehide covers closing the tab
  // or reloading, which don't always fire visibilitychange first.
  useEffect(() => {
    const flush = () => {
      if (document.visibilityState === "hidden" && dirty.current) void saveNow()
    }
    const leave = () => {
      if (dirty.current) void saveNow()
    }
    document.addEventListener("visibilitychange", flush)
    window.addEventListener("pagehide", leave)
    return () => {
      document.removeEventListener("visibilitychange", flush)
      window.removeEventListener("pagehide", leave)
    }
  }, [])

  const ui = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      const { $from, empty } = e.state.selection
      const block = $from.depth >= 1 ? $from.node(1) : null
      return {
        bold: e.isActive("bold"),
        italic: e.isActive("italic"),
        hasSelection: !empty && $from.sameParent(e.state.selection.$to),
        kind: kindOf(
          (block?.type.name === "variantBlock" ? block.attrs.blockType : "paragraph") as TextBlockType,
          block?.type.name === "variantBlock" && block.attrs.ordered === true
        ),
        blockId: (block?.attrs.blockId ?? null) as string | null,
        canUndo: e.can().undo(),
        canRedo: e.can().redo(),
        link: e.isActive("link")
      }
    }
  })

  // Counting words walks the whole document, so it waits for a pause in typing instead of
  // running on every key (and every Enter). Past a point, estimate.
  const countWords = () => {
    const doc = editor.state.doc
    return doc.content.size > 300_000
      ? Math.round(doc.content.size / 6)
      : doc.textBetween(0, doc.content.size, " ", " ").split(/\s+/).filter(Boolean).length
  }
  const [words, setWords] = useState(countWords)
  const wordsTimer = useRef(0)
  const scheduleWords = () => {
    window.clearTimeout(wordsTimer.current)
    wordsTimer.current = window.setTimeout(() => { if (!editor.isDestroyed) setWords(countWords()) }, 400)
  }
  useEffect(() => () => window.clearTimeout(wordsTimer.current), [])

  // Toolbar buttons must not steal focus, or iOS drops the keyboard.
  const keep = (e: React.PointerEvent | React.MouseEvent) => e.preventDefault()

  // Titles wrap; grow the field to fit.
  useLayoutEffect(() => {
    const el = titleEl.current
    if (!el) return
    const fit = () => {
      el.style.height = "auto"
      el.style.height = `${el.scrollHeight}px`
    }
    fit()
    // Rotating the phone or resizing the window changes where the title wraps.
    window.addEventListener("resize", fit)
    return () => window.removeEventListener("resize", fit)
  }, [title, preview])

  const back = async () => {
    if (dirty.current) await saveNow()
    const blocks = docToBlocks(editor.state.doc)
    if (!titleRef.current.trim() && !excerptOf(blocks)) {
      // Nothing was written: don't leave an empty "Untitled" behind.
      await store.remove(postId)
      engine.kick()
    }
    onBack()
  }

  const changeTags = (next: ReadonlyArray<string>) => {
    setTagsState(next)
    void store.saveTags(postId, next).then(() => engine.kick())
  }

  /** Best effort: show the preview in the theme this post would publish with. */
  const loadTheme = async () => {
    try {
      const [blog, published] = await Promise.all([api.getBlog(), api.listPublished()])
      if (blog) setBlogTitle(blog.title)
      const own = published.find((p) => p.postId === postId)?.themeId ?? null
      setTheme((t) => (t.chosen ? t : { id: own ?? blog?.themeId ?? DEFAULT_THEME, chosen: false }))
    } catch {
      // Offline: the default theme will do.
    }
  }

  const togglePreview = () => {
    setSaved(docToBlocks(editor.state.doc))
    if (!preview) void loadTheme()
    setPreview((p) => !p)
  }

  /** Before publishing: this post's edits must be on the server. */
  const prepare = async () => {
    if (dirty.current) await saveNow()
    await engine.syncNow()
    const r = await store.get(postId)
    return engine.status.connection === "online" && r !== undefined && !hasUnsyncedChanges(r)
  }

  return (
    <div className="app editor-frame" ref={frameRef}>
      <div className="chrome">
      <header className="topbar">
        <button type="button" className="back-btn" onClick={() => void back()}>‹ Posts</button>
        <div className="topbar-actions">
          <span className={`sync-dot is-${sync.connection}${sync.syncing ? " is-pending" : ""}`}
            title={sync.connection === "online" ? (sync.syncing ? "Syncing…" : "Synced") : sync.connection === "offline" ? "Offline: saved on this device" : "Connecting…"} />
          <button type="button" onClick={togglePreview} aria-pressed={preview}>{preview ? "Edit" : "Preview"}</button>
          <button type="button" onClick={() => setSheet({ kind: "publish" })}>Publish</button>
        </div>
      </header>
      <StatusBanner status={sync} />
      {notice && <p className="save-notice" role="status" onClick={() => setNotice(null)}>{notice}</p>}
      </div>

      <main className="page editor-scroll">
        {preview ? (
          <Preview title={title} tags={tags} blocks={saved} themeId={theme.id} blogTitle={blogTitle}
            onTheme={(id) => setTheme({ id, chosen: true })} />
        ) : (
          <>
            <textarea ref={titleEl} className="title-input" rows={1} readOnly={ghost} maxLength={MAX_TITLE_LENGTH} placeholder="Title" value={title}
              aria-label="Post title" tabIndex={-1} enterKeyHint="next" autoCapitalize="words"
              onChange={(e) => { setTitle(e.target.value.replace(/\n/g, " ")); scheduleSave() }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault()
                  editor.commands.focus("start")
                }
              }} />
            <TagsField tags={tags} onChange={changeTags} />
            <EditorContent editor={editor} className="pp-editor" />
            <p className="word-count" aria-live="off">{words === 1 ? "1 word" : `${words} words`}</p>
          </>
        )}
      </main>

      {!preview && (
        <nav className={`toolbar${keyboardUp ? " is-docked" : ""}`} onPointerDown={keep} onMouseDown={keep} aria-label="Formatting">
          <button type="button" className={ui.bold ? "is-on" : ""} onClick={() => { editor.chain().focus().toggleBold().run(); tick() }} aria-label="Bold"><b>B</b></button>
          <button type="button" className={ui.italic ? "is-on" : ""} onClick={() => { editor.chain().focus().toggleItalic().run(); tick() }} aria-label="Italic"><i>I</i></button>
          <button type="button" onClick={() => { setKind(editor, nextKind[ui.kind]); tick() }} aria-label="Change block type">
            {kindGlyph[ui.kind]}
          </button>
          <button type="button" className={ui.link ? "is-on" : ""} disabled={!ui.hasSelection && !ui.link} onClick={() => setSheet({ kind: "link" })} aria-label="Link">🔗</button>
          <button type="button" disabled={!ui.hasSelection} onClick={() => { editor.chain().focus().setAlt().run(); tap() }}>Alt</button>
          <button type="button" onClick={() => { editor.chain().focus().addVariant().run() }} aria-label="+ Version" title="Add a version">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3.5" /><path d="M12 8.5v7M8.5 12h7" /></svg>
          </button>
          <button type="button" disabled={!ui.blockId} onClick={() => ui.blockId && setSheet({ kind: "variants", blockId: ui.blockId, limit: false })} aria-label="Versions" title="Versions">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="7.5" y="3.5" width="13" height="13" rx="3" /><path d="M4.5 8v9a3 3 0 0 0 3 3h9" /></svg>
          </button>
          <button type="button" disabled={!ui.canUndo} onClick={() => editor.chain().focus().undo().run()} aria-label="Undo">↶</button>
          <button type="button" disabled={!ui.canRedo} onClick={() => editor.chain().focus().redo().run()} aria-label="Redo">↷</button>
        </nav>
      )}

      <Sheet open={sheet.kind === "alt"} onClose={close} title="Pick a phrase">
        {sheet.kind === "alt" && <AltSheet editor={editor} altId={sheet.altId} onDone={close} />}
      </Sheet>
      <Sheet open={sheet.kind === "link"} onClose={close} title="Link">
        {sheet.kind === "link" && <LinkSheet editor={editor} onDone={close} />}
      </Sheet>
      <Sheet open={sheet.kind === "publish"} onClose={close} title="Publish">
        {sheet.kind === "publish" && (
          <PublishSheet postId={postId} email={email} prepare={prepare}
            onPublished={(p, blog) => {
              if (p) success()
              setBlogTitle(blog.title)
              if (p) setTheme({ id: p.themeId ?? blog.themeId, chosen: false })
            }} />
        )}
      </Sheet>
      <Sheet open={sheet.kind === "variants"} onClose={close} title={sheet.kind === "variants" && sheet.limit ? "Too many versions" : "Versions"}>
        {sheet.kind === "variants" && <VariantSheet editor={editor} blockId={sheet.blockId} limit={sheet.limit} onDone={close} />}
      </Sheet>
    </div>
  )
}
