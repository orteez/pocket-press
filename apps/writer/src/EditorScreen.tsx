import { docToBlocks, blocksToDoc, endComposition, insertKept, isKeptType, pocketPressExtensions, type TextBlockType } from "@pocketpress/editor"
import { DEFAULT_THEME, excerptOf, imageIdOf, MAX_IMAGES_PER_POST, MAX_TITLE_LENGTH, sameTags, type Block, type ThemeId, type Tweaks } from "@pocketpress/schema"
import { EditorContent, useEditor, useEditorState } from "@tiptap/react"
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { flushSync } from "react-dom"
import { takeKeyboard } from "./titleFocus.ts"
import { useAccount, useEngineStatus } from "./account.tsx"
import { ErrorBoundary } from "./ErrorBoundary.tsx"
import { ImageSheet } from "./ImageSheet.tsx"
import { versionMark } from "./versionMark.ts"
import { lsGet } from "./safeStorage.ts"
import { AltPopover } from "./AltPopover.tsx"
import { applyBlocks, FROM_STORE } from "./applyBlocks.ts"
import { api } from "./api.ts"
import { openAlt } from "./openAlt.ts"
import { BlockPicker, type BlockKind } from "./BlockPicker.tsx"
import { EditorsRead } from "./EditorsRead.tsx"
import { FixMistakes } from "./FixMistakes.tsx"
import { isQuotaError, postProblem } from "./local/resilience.ts"
import { hasUnsyncedChanges, sameBlocks, type PostRecord } from "./local/store.ts"
import { Preview } from "./Preview.tsx"
import { LinkSheet } from "./LinkSheet.tsx"
import { PublishSheet } from "./PublishSheet.tsx"
import { SelectionMenu } from "./SelectionMenu.tsx"
import { SlashMenu } from "./SlashMenu.tsx"
import { TagsField } from "./TagsField.tsx"
import { Sheet } from "./Sheet.tsx"
import { success, tap, tick } from "./haptics.ts"
import { StatusBanner } from "./StatusBanner.tsx"
import { SuggestWording } from "./SuggestWording.tsx"
import { useViewportFrame } from "./useKeyboardInset.ts"
import { VariantSheet } from "./VariantSheet.tsx"

type SheetState =
  | { kind: "none" }
  | { kind: "variants"; blockId: string; limit: boolean }
  | { kind: "publish" }
  | { kind: "read"; blocks: ReadonlyArray<Block> }
  | { kind: "suggest"; blockId: string }
  | { kind: "fix"; blockId: string }
  | { kind: "link" }
  | { kind: "image"; blockId: string }

const kindGlyph: Record<BlockKind, string> = { paragraph: "¶", h2: "H2", h3: "H3", quote: "❝", bullets: "•", numbers: "1." }
const kindOf = (type: TextBlockType, level: number, ordered: boolean): BlockKind =>
  type === "list" ? (ordered ? "numbers" : "bullets")
  : type === "heading" ? (level === 3 ? "h3" : "h2")
  : type

type Load = { kind: "loading" } | { kind: "ready"; record: PostRecord } | { kind: "missing"; offline: boolean }

/** Finds the post on this device, or fetches it, then shows the editor. */
export const EditorScreen = ({ postId, ai, onBack }: { postId: string; /** AI help is on in Settings. */ ai: boolean; onBack: () => void }) => {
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
      ? <ErrorBoundary resetKey={postId} onBack={onBack} extra={<DeleteBroken postId={postId} onBack={onBack} />}><PostEditor record={load.record} ai={ai} onBack={onBack} /></ErrorBoundary>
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

/** Where each post's editor was scrolled to, so it's there again after the preview or the posts list. This session only. */
const places = new Map<string, number>()

const PostEditor = ({ record, ai, onBack }: { record: PostRecord; ai: boolean; onBack: () => void }) => {
  const { postId } = record
  const { store, engine, email, ghost, images } = useAccount()
  const sync = useEngineStatus()
  const [sheet, setSheet] = useState<SheetState>({ kind: "none" })
  /** The open phrase popover; a null id is a phrase still waiting for its first alternative. `key` outlives that wait, so its field keeps the keyboard. */
  const [alt, setAlt] = useState<{ altId: string | null; key: string } | null>(null)
  const [blockPickerOpen, setBlockPickerOpen] = useState(false)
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
  const [tweaks, setTweaks] = useState<Tweaks>()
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
  const [mark] = useState(versionMark)
  const keyboardUp = useViewportFrame(frameRef)
  const close = useCallback(() => setSheet({ kind: "none" }), [])
  const closeAlt = useCallback(() => setAlt(null), [])
  const closeBlockPicker = useCallback(() => setBlockPickerOpen(false), [])
  const openSheet = useCallback((next: SheetState) => {
    setAlt(null)
    setBlockPickerOpen(false)
    setSheet(next)
  }, [])

  // A post just made with "New post" opens with its title ready to type. Any other post opens
  // with the keyboard down.
  useLayoutEffect(() => {
    const typed = takeKeyboard(postId, titleEl.current)
    if (!typed) return
    setTitle(typed.slice(0, MAX_TITLE_LENGTH))
    scheduleSave()
  }, [])

  // Callbacks from inside ProseMirror plugins are wired once; route them through a ref.
  const openRef = useRef<{ variants: (pos: number, limit: boolean) => void }>({ variants: () => {} })
  const fileEl = useRef<HTMLInputElement>(null)
  /** Says which version is shown, for a screen reader. */
  const announceEl = useRef<HTMLParagraphElement>(null)

  const extensions = useMemo(() => pocketPressExtensions({
    onOpen: (info) => {
      setBlockPickerOpen(false)
      setAlt({ altId: info.altId, key: info.altId })
    },
    onOpenVariants: (pos) => openRef.current.variants(pos, false),
    onVariantLimit: (pos) => openRef.current.variants(pos, true),
    onVariantChange: (description) => {
      tick()
      if (announceEl.current) announceEl.current.textContent = description
    },
    onExitTop: () => {
      const el = titleEl.current
      if (!el) return
      el.focus()
      const end = el.value.length
      el.setSelectionRange(end, end)
    },
    placeholder: "Write something, or type / for blocks…",
    image: {
      open: (blockId) => openSheet({ kind: "image", blockId }),
      show: (imageId, use) => {
        let stop: (() => void) | undefined
        let gone = false
        images().then((i) => { if (!gone) stop = i.show(imageId, use) }, () => use(null))
        return () => {
          gone = true
          stop?.()
        }
      }
    }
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
    engine.kick(0, postId)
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
    if (!id) return
    endComposition(editor.view)
    openSheet({ kind: "variants", blockId: id, limit })
  }

  // Leaving the editor some other way than the back button (the browser's back, a link):
  // write pending edits instead of dropping them with the timer. useEditor destroys the
  // editor after this runs, so its document is still there to read.
  useEffect(() => () => {
    window.clearTimeout(saveTimer.current)
    if (!dirty.current || editor.isDestroyed) return
    dirty.current = false
    const blocks = docToBlocks(editor.state.doc)
    void store.saveEdit(postId, titleRef.current, blocks, base.current).then(() => engine.kick(0, postId))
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
      const isVariant = block?.type.name === "variantBlock"
      const variants = isVariant ? (block.attrs.variants as ReadonlyArray<unknown> | undefined) : undefined
      return {
        bold: e.isActive("bold"),
        italic: e.isActive("italic"),
        code: e.isActive("code"),
        hasSelection: !empty && $from.sameParent(e.state.selection.$to),
        kind: kindOf(
          (isVariant ? block.attrs.blockType : "paragraph") as TextBlockType,
          isVariant && typeof block.attrs.level === "number" ? block.attrs.level : 2,
          isVariant && block.attrs.ordered === true
        ),
        blockId: (block?.attrs.blockId ?? null) as string | null,
        variantCount: variants?.length ?? 1,
        canMoveUp: e.can().moveBlock(-1),
        canMoveDown: e.can().moveBlock(1),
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

  const startAlt = () => {
    endComposition(editor.view)
    const next = openAlt(editor)
    if (!next) return
    // Rendered before the tap ends, so the popover's field can take the keyboard (iOS).
    flushSync(() => {
      setBlockPickerOpen(false)
      setAlt({ ...next, key: next.altId ?? "new" })
    })
    tap()
  }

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

  // The editor and the preview share one scroller: the preview starts at its top, the editor where
  // it was left. After the title is fitted, which changes how far there is to scroll.
  const scroller = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const top = preview ? 0 : places.get(postId)
    if (top !== undefined && scroller.current) scroller.current.scrollTop = top
  }, [preview])

  const back = async () => {
    if (dirty.current) await saveNow()
    const blocks = docToBlocks(editor.state.doc)
    if (!titleRef.current.trim() && !excerptOf(blocks) && !blocks.some((b) => isKeptType(b.type))) {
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
      if (blog) {
        setBlogTitle(blog.title)
        setTweaks(blog.tweaks)
      }
      const own = published.find((p) => p.postId === postId)?.themeId ?? null
      setTheme((t) => (t.chosen ? t : { id: own ?? blog?.themeId ?? DEFAULT_THEME, chosen: false }))
    } catch {
      // Offline: the default theme will do.
    }
  }

  const togglePreview = () => {
    setAlt(null)
    setBlockPickerOpen(false)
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

  /** Close the sheet and bring a block into view, without putting the caret anywhere. */
  const showBlock = (blockId: string) => {
    close()
    window.setTimeout(() => editor.view.dom.querySelector(`[data-block-id="${CSS.escape(blockId)}"]`)?.scrollIntoView({ block: "center" }), 0)
  }

  // Known from the server, or (with no connection yet) from last time.
  const canAddPictures = !ghost && (sync.images !== undefined || (sync.connection !== "online" && lsGet(`pp.${email}.imageBase`) !== null))
  const pickPicture = canAddPictures ? () => fileEl.current?.click() : undefined

  const addPicture = async (file: File) => {
    let count = 0
    editor.state.doc.forEach((n) => { if (n.type.name === "keptBlock" && imageIdOf((n.attrs.block as Block).attrs)) count++ })
    if (count >= MAX_IMAGES_PER_POST) return setNotice(`A post can hold up to ${MAX_IMAGES_PER_POST} pictures.`)
    setNotice("Adding the picture…")
    try {
      const block = await (await images()).add(file)
      // The writer may have left while it was being resized: put it at the end of the post instead.
      if (editor.isDestroyed) {
        await store.update(postId, (r) => (!r || r.deleted ? undefined : { ...r, blocks: [...r.blocks, block], updatedAt: new Date().toISOString() }))
        engine.kick(0, postId)
      } else insertKept(editor, block)
      setNotice(null)
    } catch (error) {
      setNotice(isQuotaError(error) ? "This device is out of storage, so the picture couldn't be added."
        : error instanceof Error && error.name !== "TypeError" && error.message ? error.message : "Couldn't add that picture.")
    }
  }

  /** Addresses the preview frame can load this draft's pictures from. */
  const [pictures, setPictures] = useState<ReadonlyMap<string, string>>()
  useEffect(() => {
    if (!preview || !saved.some((b) => b.type === "image" && imageIdOf(b.attrs))) return
    void images().then((i) => i.previewSources(saved)).then(setPictures).catch(() => {})
  }, [preview, saved])

  const pictureQueue = {
    waiting: async () => {
      const blocks = docToBlocks(editor.state.doc)
      if (!blocks.some((b) => b.type === "image" && imageIdOf(b.attrs))) return { count: 0 }
      const i = await images()
      i.kick()
      return i.waiting(blocks)
    },
    subscribe: async (f: () => void) => (await images()).subscribe(f)
  }

  const aiHelp = sync.ai && ai && !ghost
  const overlayOpen = sheet.kind !== "none" || alt !== null || blockPickerOpen

  return (
    <div className="app editor-frame" ref={frameRef}>
      <div className="chrome">
      <header className="topbar">
        <button type="button" className="back-btn" onClick={() => void back()}>‹ Posts</button>
        <div className="topbar-actions">
          <span className={`sync-dot is-${sync.connection}${sync.syncing ? " is-pending" : ""}`}
            title={sync.connection === "online" ? (sync.syncing ? "Syncing…" : "Synced") : sync.connection === "offline" ? "Offline: saved on this device" : "Connecting…"} />
          <button type="button" onClick={togglePreview} aria-pressed={preview}>{preview ? "Edit" : "Preview"}</button>
          <button type="button" onClick={() => openSheet({ kind: "publish" })}>Publish</button>
        </div>
      </header>
      <StatusBanner status={sync} />
      <p className="sr-only" role="status" ref={announceEl} />
      {notice && <p className="save-notice" role="status" onClick={() => setNotice(null)}>{notice}</p>}
      </div>

      <main className={`page editor-scroll${preview ? " is-preview" : ""}`} ref={scroller}
        onScroll={(e) => { if (!preview) places.set(postId, e.currentTarget.scrollTop) }}>
        {preview ? (
          <Preview title={title} tags={tags} blocks={saved} themeId={theme.id} blogTitle={blogTitle} tweaks={tweaks}
            onTheme={(id) => setTheme({ id, chosen: true })} pictures={pictures} />
        ) : (
          <>
            <textarea ref={titleEl} className="title-input" rows={1} readOnly={ghost} maxLength={MAX_TITLE_LENGTH} placeholder="Title" value={title}
              aria-label="Post title" enterKeyHint="next" autoCapitalize="words"
              onChange={(e) => { setTitle(e.target.value.replace(/\n/g, " ")); scheduleSave() }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault()
                  editor.commands.focus("start")
                } else if (e.key === "ArrowDown") {
                  const el = e.currentTarget
                  if (el.selectionStart === el.selectionEnd && el.selectionEnd === el.value.length) {
                    e.preventDefault()
                    editor.commands.focus("start")
                  }
                }
              }} />
            <TagsField tags={tags} onChange={changeTags} />
            <EditorContent editor={editor} className="pp-editor" data-version-mark={mark} />
            <p className="word-count" aria-live="off">{words === 1 ? "1 word" : `${words} words`}</p>
            {aiHelp && (
              <button type="button" className="read-btn" onClick={() => openSheet({ kind: "read", blocks: docToBlocks(editor.state.doc) })}>Editor's read</button>
            )}
          </>
        )}
      </main>

      {!preview && !ghost && (
        <>
          <SlashMenu editor={editor} frameRef={frameRef} disabled={sheet.kind !== "none" || alt !== null} onImage={pickPicture} />
          <SelectionMenu editor={editor} frameRef={frameRef} suppressed={overlayOpen} onOpenLink={() => openSheet({ kind: "link" })} onAlt={startAlt} />
          {alt && <AltPopover key={alt.key} editor={editor} altId={alt.altId} frameRef={frameRef} onAdded={(altId) => setAlt({ altId, key: alt.key })} onDone={closeAlt} />}
          <BlockPicker open={blockPickerOpen} active={ui.kind} editor={editor} frameRef={frameRef} onClose={closeBlockPicker} onImage={pickPicture} />
        </>
      )}

      {!preview && (
        <nav className={`toolbar${keyboardUp ? " is-docked" : ""}`} onPointerDown={keep} onMouseDown={keep} aria-label="Formatting">
          <button
            type="button"
            className={`toolbar-kind${blockPickerOpen ? " is-on" : ""}`}
            aria-label="Change block type"
            aria-haspopup="menu"
            aria-expanded={blockPickerOpen}
            onClick={() => {
              setAlt(null)
              setBlockPickerOpen((o) => !o)
              tick()
            }}
          >
            <span>{kindGlyph[ui.kind]}</span>
          </button>
          <button type="button" className={ui.bold ? "is-on" : ""} onClick={() => { editor.chain().focus().toggleBold().run(); tick() }} aria-label="Bold"><b>B</b></button>
          <button type="button" className={ui.italic ? "is-on" : ""} onClick={() => { editor.chain().focus().toggleItalic().run(); tick() }} aria-label="Italic"><i>I</i></button>
          <button type="button" className={ui.code ? "is-on" : ""} onClick={() => { editor.chain().focus().toggleCode().run(); tick() }} aria-label="Code" title="Inline code">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8.5 7.5 4 12l4.5 4.5M15.5 7.5 20 12l-4.5 4.5" /></svg>
          </button>
          <button type="button" className={ui.link ? "is-on" : ""} disabled={!ui.hasSelection && !ui.link} onClick={() => openSheet({ kind: "link" })} aria-label="Link" title="Link">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.07 0l2.83-2.83a5 5 0 0 0-7.07-7.07L11.4 4.5" /><path d="M14 11a5 5 0 0 0-7.07 0L4.1 13.83a5 5 0 0 0 7.07 7.07l1.43-1.4" /></svg>
          </button>
          <button type="button" className="toolbar-alt" disabled={!ui.hasSelection} onClick={startAlt}>Alt</button>
          <button type="button" onClick={() => { endComposition(editor.view); editor.chain().focus().addVariant().run() }} aria-label="+ Version" title="Add a version">
            <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3.5" /><path d="M12 8.5v7M8.5 12h7" /></svg>
          </button>
          <button
            type="button"
            className="toolbar-versions"
            disabled={!ui.blockId}
            onClick={() => {
              if (!ui.blockId) return
              endComposition(editor.view)
              openSheet({ kind: "variants", blockId: ui.blockId, limit: false })
            }}
            aria-label="Versions"
            title="Versions"
          >
            <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="7.5" y="3.5" width="13" height="13" rx="3" /><path d="M4.5 8v9a3 3 0 0 0 3 3h9" /></svg>
            {ui.variantCount > 1 && <span className="toolbar-badge" aria-hidden="true">{ui.variantCount}</span>}
          </button>
          <button type="button" disabled={!ui.canMoveUp} onClick={() => { editor.chain().focus(undefined, { scrollIntoView: false }).moveBlock(-1).run(); tick() }} aria-label="Move block up" title="Move block up">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5" /></svg>
          </button>
          <button type="button" disabled={!ui.canMoveDown} onClick={() => { editor.chain().focus(undefined, { scrollIntoView: false }).moveBlock(1).run(); tick() }} aria-label="Move block down" title="Move block down">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 5v14M5.5 12.5 12 19l6.5-6.5" /></svg>
          </button>
        </nav>
      )}

      <input ref={fileEl} type="file" accept="image/*" hidden aria-label="Add a picture"
        onChange={(e) => {
          const file = e.target.files?.[0]
          // Cleared so the same picture can be picked again.
          e.target.value = ""
          if (file) void addPicture(file)
        }} />
      <Sheet open={sheet.kind === "image"} onClose={close} title="Picture">
        {sheet.kind === "image" && <ImageSheet editor={editor} blockId={sheet.blockId} />}
      </Sheet>
      <Sheet open={sheet.kind === "link"} onClose={close} title="Link">
        {sheet.kind === "link" && <LinkSheet editor={editor} onDone={close} />}
      </Sheet>
      <Sheet open={sheet.kind === "publish"} onClose={close} title="Publish">
        {sheet.kind === "publish" && (
          <PublishSheet postId={postId} email={email} prepare={prepare} pictures={pictureQueue}
            onPublished={(p, blog) => {
              if (p) success()
              setBlogTitle(blog.title)
              setTweaks(blog.tweaks)
              if (p) setTheme({ id: p.themeId ?? blog.themeId, chosen: false })
            }} />
        )}
      </Sheet>
      <Sheet open={sheet.kind === "read"} onClose={close} title="Editor's read">
        {sheet.kind === "read" && <EditorsRead email={email} postId={postId} title={title} blocks={sheet.blocks} onShow={showBlock} />}
      </Sheet>
      <Sheet open={sheet.kind === "variants"} onClose={close} title={sheet.kind === "variants" && sheet.limit ? "Too many versions" : "Versions"}>
        {sheet.kind === "variants" && <VariantSheet editor={editor} blockId={sheet.blockId} limit={sheet.limit} onDone={close}
          onSuggest={aiHelp ? () => openSheet({ kind: "suggest", blockId: sheet.blockId }) : undefined}
          onFix={aiHelp ? () => openSheet({ kind: "fix", blockId: sheet.blockId }) : undefined} />}
      </Sheet>
      <Sheet open={sheet.kind === "suggest"} onClose={close} title="Suggest wording">
        {sheet.kind === "suggest" && <SuggestWording editor={editor} postId={postId} title={title} blockId={sheet.blockId} onDone={close} />}
      </Sheet>
      <Sheet open={sheet.kind === "fix"} onClose={close} title="Fix mistakes">
        {sheet.kind === "fix" && <FixMistakes editor={editor} postId={postId} blockId={sheet.blockId} onDone={close} />}
      </Sheet>
    </div>
  )
}
