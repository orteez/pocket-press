import { tagSlug, type Publication } from "@pocketpress/schema"
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { useConfirm } from "./Confirm.tsx"
import { api } from "./api.ts"
import { useAccount, useEngineStatus } from "./account.tsx"
import { ago, useMinute } from "./ago.ts"
import type { ListEntry } from "./local/store.ts"
import { StatusBanner } from "./StatusBanner.tsx"

/** How far a row must be dragged left, in px, for letting go to archive it. */
const ARCHIVE_DISTANCE = 96

/**
 * A row you can drag left to archive. Touch and pen only (a mouse has the Archive button on
 * hover), and only once the drag is clearly sideways, so scrolling the list is never disturbed.
 * The action happens at release, like the version swipe in the editor.
 */
const SwipeRow = ({ onArchive, children }: { onArchive: () => void | Promise<void>; children: ReactNode }) => {
  const slide = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: number; x: number; y: number; active: boolean } | null>(null)
  const swiped = useRef(false)
  const archiving = useRef<number | undefined>(undefined)
  const [armed, setArmed] = useState(false)

  const move = (dx: number) => {
    const el = slide.current
    if (!el) return
    el.style.transform = dx === 0 ? "" : `translateX(${dx}px)`
  }
  const end = (commit: boolean) => {
    const el = slide.current
    drag.current = null
    setArmed(false)
    if (!el) return
    el.style.transition = "transform 160ms ease-out"
    if (commit) {
      el.style.transform = "translateX(-100%)"
      // Once only, and never after the row is gone; if archiving fails the row slides back.
      archiving.current ??= window.setTimeout(() => {
        archiving.current = undefined
        void Promise.resolve(onArchive()).catch(() => {
          if (slide.current) slide.current.style.transform = ""
        })
      }, 150)
    } else {
      el.style.transform = ""
    }
  }

  useEffect(() => () => window.clearTimeout(archiving.current), [])

  return (
    <div className="post-row">
      <div className={`post-reveal${armed ? " is-armed" : ""}`} aria-hidden="true">Archive</div>
      <div
        ref={slide}
        className="post-slide"
        onPointerDown={(e) => {
          if (e.pointerType === "mouse" || !e.isPrimary || archiving.current !== undefined) return
          drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, active: false }
          swiped.current = false
          if (slide.current) slide.current.style.transition = "none"
        }}
        onPointerMove={(e) => {
          const d = drag.current
          if (!d || d.id !== e.pointerId) return
          const dx = e.clientX - d.x
          const dy = e.clientY - d.y
          if (!d.active) {
            if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return
            if (Math.abs(dy) > Math.abs(dx) || dx > 0) { drag.current = null; return } // a scroll, or the wrong way
            d.active = true
            e.currentTarget.style.willChange = "transform" // a compositor layer only for the row being dragged, not all of them
            e.currentTarget.setPointerCapture(e.pointerId)
          }
          swiped.current = true
          const pulled = Math.min(0, dx)
          move(pulled)
          setArmed(pulled <= -ARCHIVE_DISTANCE)
        }}
        onPointerUp={(e) => {
          const d = drag.current
          if (!d || d.id !== e.pointerId || !d.active) { drag.current = null; return }
          end(e.clientX - d.x <= -ARCHIVE_DISTANCE)
        }}
        onTransitionEnd={(e) => { e.currentTarget.style.willChange = "" }}
        onPointerCancel={() => { if (drag.current?.active) end(false); else drag.current = null }}
        onClickCapture={(e) => {
          // The tap that ends a drag must not open the post.
          if (swiped.current) { e.preventDefault(); e.stopPropagation(); swiped.current = false }
        }}
      >
        {children}
      </div>
    </div>
  )
}

/** Every post on this device, which the sync engine keeps in step with the server. */
export const PostsList = ({ onOpen, onInbox, ai, onAssistants, onBlog, onAccount, email, onSignOut }: {
  onOpen: (postId: string) => void
  onInbox: () => void
  ai: boolean
  onAssistants: () => void
  onBlog: () => void
  onAccount: () => void
  email: string
  onSignOut: () => void
}) => {
  const [ask, confirmSheet] = useConfirm()
  const { store, engine } = useAccount()
  const status = useEngineStatus()
  const [rows, setRows] = useState<ReadonlyArray<ListEntry> | null>(null)
  const [waiting, setWaiting] = useState(0)
  const [filter, setFilter] = useState<string | null>(null)
  /** The main list, or the archive (where posts can be restored or deleted for good). */
  const [archive, setArchive] = useState(false)
  /** The last post archived, for a few seconds of Undo. */
  const [undo, setUndo] = useState<{ postId: string; title: string } | null>(null)
  const undoTimer = useRef<number | undefined>(undefined)
  /** Published posts by id, when the server could be asked. */
  const [published, setPublished] = useState<ReadonlyMap<string, Publication>>(new Map())
  const connection = status.connection

  useEffect(() => {
    // A sync that downloads many posts changes the store many times: read the list once per burst, not once per change.
    const coalesced = (read: () => Promise<void>) => {
      let busy = false, again = false
      const run = (): void => {
        if (busy) { again = true; return }
        busy = true
        void read().finally(() => {
          busy = false
          if (again) { again = false; run() }
        })
      }
      return run
    }
    const refresh = coalesced(() => store.list().then(setRows))
    const refreshInbox = coalesced(() => store.fragments().then((all) => setWaiting(all.filter((f) => f.usedIn === null).length)))
    refresh()
    refreshInbox()
    const stop = store.subscribe(refresh)
    const stopInbox = store.subscribeFragments(refreshInbox)
    void engine.syncNow()
    api.listPublished().then((all) => setPublished(new Map(all.map((p) => [p.postId, p]))), () => {})
    return () => {
      stop()
      stopInbox()
    }
  }, [store, engine])

  const creating = useRef(false)
  /** A double tap must make one post, not two. */
  const create = async () => {
    if (creating.current) return
    creating.current = true
    try {
      onOpen(await store.create())
    } finally {
      creating.current = false
    }
  }
  useMinute()

  /** Every tag in use, most used first. */
  const allTags = useMemo(() => {
    const count = new Map<string, { tag: string; n: number }>()
    for (const r of rows?.filter((x) => !!x.archived === archive) ?? []) for (const t of r.tags) {
      const k = tagSlug(t)
      count.set(k, { tag: count.get(k)?.tag ?? t, n: (count.get(k)?.n ?? 0) + 1 })
    }
    return [...count.entries()].sort((a, b) => b[1].n - a[1].n || a[0].localeCompare(b[0])).map(([slug, { tag }]) => ({ slug, tag }))
  }, [rows, archive])
  const archivedCount = rows?.filter((r) => r.archived).length ?? 0
  const inView = useMemo(() => rows?.filter((r) => r.archived === archive) ?? null, [rows, archive])
  const shown = filter === null ? inView : inView?.filter((r) => r.tags.some((t) => tagSlug(t) === filter)) ?? null
  useEffect(() => {
    if (archive && archivedCount === 0) setArchive(false)
  }, [archive, archivedCount])
  useEffect(() => {
    if (filter !== null && !allTags.some((t) => t.slug === filter)) setFilter(null)
  }, [allTags, filter])

  const archiveRow = async (row: ListEntry) => {
    await store.setArchived(row.postId, true)
    engine.kick()
    window.clearTimeout(undoTimer.current)
    setUndo({ postId: row.postId, title: row.title })
    undoTimer.current = window.setTimeout(() => setUndo(null), 6000)
  }
  const restore = async (postId: string) => {
    window.clearTimeout(undoTimer.current)
    setUndo(null)
    await store.setArchived(postId, false)
    engine.kick()
  }
  useEffect(() => () => window.clearTimeout(undoTimer.current), [])

  const remove = async (row: ListEntry) => {
    if (!(await ask({ title: `Delete “${row.title || "Untitled"}”?`, message: "This can't be undone.", action: "Delete" }))) return
    await store.remove(row.postId)
    engine.kick()
  }

  return (
    <div className="app">
      <div className="chrome">
        <header className="topbar">
          <span className="brand">PocketPress</span>
          <div className="topbar-actions">
            <button type="button" onClick={onBlog}>Blog</button>
            <button type="button" className="inbox-btn" onClick={onInbox}>
              Inbox{waiting > 0 && <span className="inbox-count" aria-label={`${waiting} waiting`}>{waiting}</span>}
            </button>
            <span className={`sync-dot is-${connection}`} title={connection === "offline" ? "Offline" : connection === "online" ? "Connected" : "Connecting…"} />
          </div>
        </header>
        <StatusBanner status={status} />
      </div>
      <main className="page posts">
        <div className="posts-head">
          <h1>{archive ? "Archived" : "Posts"}</h1>
          {archive
            ? <button type="button" className="link-btn back-to-posts" onClick={() => setArchive(false)}>‹ Posts</button>
            : <button type="button" className="primary-btn new-post" onClick={() => void create()}>+ New post</button>}
        </div>
        {allTags.length > 0 && (
          <div className="tag-filter" role="toolbar" aria-label="Filter by tag">
            <button type="button" className={filter === null ? "is-on" : ""} aria-pressed={filter === null} onClick={() => setFilter(null)}>All</button>
            {allTags.map(({ slug, tag }) => (
              <button key={slug} type="button" className={filter === slug ? "is-on" : ""} aria-pressed={filter === slug}
                onClick={() => setFilter(filter === slug ? null : slug)}>#{tag}</button>
            ))}
          </div>
        )}
        {rows === null || shown === null ? null : shown.length === 0 && filter === null ? (
          <p className="posts-empty">{archive ? "Nothing archived." : rows.length === 0 ? "No posts yet. Start one with “New post”." : "Everything is archived."}</p>
        ) : (
          <ul className="posts-list">
            {shown.map((row) => (
              <li key={row.postId}>
                {archive ? (
                  <div className="post-slide">
                  <button type="button" className="post-open" onClick={() => onOpen(row.postId)}>
                    <span className={`post-title${row.title ? "" : " is-untitled"}`}>{row.title || "Untitled"}</span>
                    {row.excerpt && <span className="post-excerpt">{row.excerpt}</span>}
                    <span className="post-meta">
                      {published.has(row.postId) && <span className="post-badge">Published</span>}
                      {ago(row.updatedAt)}
                      {row.tags.length > 0 && <> · <span className="post-tags">{row.tags.map((t) => `#${t}`).join(" ")}</span></>}
                      {row.unsynced && <> · {connection === "online" ? "syncing" : "on this device only"}</>}
                    </span>
                  </button>
                    <div className="post-actions">
                      <button type="button" className="post-action" aria-label={`Restore ${row.title || "Untitled"}`} onClick={() => void restore(row.postId)}>Restore</button>
                      <button type="button" className="post-action is-danger" aria-label={`Delete ${row.title || "Untitled"}`} onClick={() => void remove(row)}>Delete</button>
                    </div>
                  </div>
                ) : (
                  <SwipeRow onArchive={() => archiveRow(row)}>
                  <button type="button" className="post-open" onClick={() => onOpen(row.postId)}>
                    <span className={`post-title${row.title ? "" : " is-untitled"}`}>{row.title || "Untitled"}</span>
                    {row.excerpt && <span className="post-excerpt">{row.excerpt}</span>}
                    <span className="post-meta">
                      {published.has(row.postId) && <span className="post-badge">Published</span>}
                      {ago(row.updatedAt)}
                      {row.tags.length > 0 && <> · <span className="post-tags">{row.tags.map((t) => `#${t}`).join(" ")}</span></>}
                      {row.unsynced && <> · {connection === "online" ? "syncing" : "on this device only"}</>}
                    </span>
                  </button>
                    <button type="button" className="post-archive" aria-label={`Archive ${row.title || "Untitled"}`} onClick={() => void archiveRow(row)}>Archive</button>
                  </SwipeRow>
                )}
              </li>
            ))}
          </ul>
        )}
        {!archive && archivedCount > 0 && (
          <button type="button" className="link-btn archived-link" onClick={() => setArchive(true)}>Archived ({archivedCount})</button>
        )}
        <footer className="account">
          <button type="button" className="account-email account-link" onClick={onAccount}>Signed in as {email}</button>
          <div className="account-actions">
            {ai && <button type="button" className="link-btn" onClick={onAssistants}>Assistants</button>}
            <button type="button" className="link-btn" onClick={onSignOut}>Sign out</button>
          </div>
        </footer>
      </main>
      {undo && (
        <div className="undo-bar" role="status">
          <span className="undo-text">Archived “{undo.title || "Untitled"}”</span>
          <button type="button" onClick={() => void restore(undo.postId)}>Undo</button>
        </div>
      )}
      {confirmSheet}
    </div>
  )
}
