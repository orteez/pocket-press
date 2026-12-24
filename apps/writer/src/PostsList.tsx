import { tagSlug, type Publication } from "@pocketpress/schema"
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { api } from "./api.ts"
import { useAccount, useEngineStatus } from "./account.tsx"
import { ago, useMinute } from "./ago.ts"
import type { ListEntry } from "./local/store.ts"
import { tap, tick } from "./haptics.ts"
import { dropKeyboard, holdKeyboard } from "./titleFocus.ts"
import { StatusBanner } from "./StatusBanner.tsx"
import { undoable } from "./Toast.tsx"
import { lastRows, useRemembered, useScrollRestore } from "./useScrollRestore.ts"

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
  const armedRef = useRef(false)

  const move = (dx: number) => {
    const el = slide.current
    if (!el) return
    el.style.transform = dx === 0 ? "" : `translateX(${dx}px)`
  }
  const end = (commit: boolean) => {
    const el = slide.current
    drag.current = null
    setArmed(false)
    armedRef.current = false
    if (!el) return
    el.style.transition = "transform 160ms ease-out"
    if (commit) {
      tap()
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
            e.currentTarget.setPointerCapture(e.pointerId)
          }
          swiped.current = true
          const pulled = Math.min(0, dx)
          move(pulled)
          const nowArmed = pulled <= -ARCHIVE_DISTANCE
          if (nowArmed !== armedRef.current) { armedRef.current = nowArmed; tick() }
          setArmed(nowArmed)
        }}
        onPointerUp={(e) => {
          const d = drag.current
          if (!d || d.id !== e.pointerId || !d.active) { drag.current = null; return }
          end(e.clientX - d.x <= -ARCHIVE_DISTANCE)
        }}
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
  const { store, engine, ghost } = useAccount()
  const status = useEngineStatus()
  const [readRows, writeRows] = lastRows<ReadonlyArray<ListEntry>>(store, "posts")
  const [stored, setRows] = useState<ReadonlyArray<ListEntry> | null>(readRows)
  /** Posts deleted a moment ago: gone from view, still in the store until the Undo runs out. */
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set())
  const rows = useMemo(() => (stored && hidden.size > 0 ? stored.filter((r) => !hidden.has(r.postId)) : stored), [stored, hidden])
  const [waiting, setWaiting] = useState(0)
  const [filter, setFilter] = useRemembered<string | null>(`posts.filter.${email}`, null)
  /** The main list, or the archive (where posts can be restored or deleted for good). */
  const [archive, setArchive] = useRemembered(`posts.archive.${email}`, false)
  /** Published posts by id, when the server could be asked. */
  const [published, setPublished] = useState<ReadonlyMap<string, Publication>>(new Map())
  const connection = status.connection
  const [seedNote, setSeedNote] = useState<string | null>(null)
  /** Dev tools only: add the sample posts on the server, then pull them down. */
  const seed = async () => {
    try {
      const { created } = await api.seedSamplePosts()
      setSeedNote(created === 0 ? "You already have every sample post." : `Added ${created} sample post${created === 1 ? "" : "s"}.`)
      await engine.syncNow()
    } catch {
      setSeedNote("Couldn't add sample posts. Is the server running with DEV_TOOLS=1?")
    }
  }

  useEffect(() => {
    const refresh = () => void store.list().then((r) => { writeRows(r); setRows(r) })
    const refreshInbox = () => void store.fragments().then((all) => setWaiting(all.filter((f) => f.usedIn === null).length))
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
    const holdFor = holdKeyboard() // still inside the tap, so iOS raises it
    try {
      const postId = await store.create()
      holdFor(postId)
      onOpen(postId)
    } catch (error) {
      dropKeyboard()
      throw error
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
  const archivedCount = stored?.filter((r) => r.archived).length ?? 0
  const inView = useMemo(() => rows?.filter((r) => r.archived === archive) ?? null, [rows, archive])
  const shown = filter === null ? inView : inView?.filter((r) => r.tags.some((t) => tagSlug(t) === filter)) ?? null
  useScrollRestore(`posts.${email}.${archive}.${filter}`, shown !== null)
  useEffect(() => {
    if (rows !== null && archive && archivedCount === 0) setArchive(false)
  }, [rows, archive, archivedCount])
  useEffect(() => {
    if (rows !== null && filter !== null && !allTags.some((t) => t.slug === filter)) setFilter(null)
  }, [rows, allTags, filter])

  const setArchived = async (postId: string, archived: boolean) => {
    await store.setArchived(postId, archived)
    engine.kick()
  }
  const archiveRow = async (row: ListEntry) => {
    await setArchived(row.postId, true)
    undoable({ message: `Archived “${row.title || "Untitled"}”`, undo: () => setArchived(row.postId, false) })
  }
  const restore = (postId: string) => setArchived(postId, false)

  /** Gone at once; the real delete (which syncs as a tombstone) waits for the Undo to run out. */
  const remove = (row: ListEntry) => {
    const forget = () => setHidden((h) => (h.has(row.postId) ? new Set([...h].filter((x) => x !== row.postId)) : h))
    setHidden((h) => new Set(h).add(row.postId))
    undoable({
      key: row.postId,
      message: `Deleted “${row.title || "Untitled"}”`,
      undo: forget,
      commit: async () => {
        await store.remove(row.postId)
        engine.kick()
        forget()
      }
    })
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
            : ghost ? null : <button type="button" className="primary-btn new-post" onClick={() => void create()}>+ New post</button>}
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
        {status.devTools && !archive && (
          <div className="dev-tools posts-dev">
            <h2>Local testing</h2>
            <button type="button" className="secondary-btn" onClick={() => void seed()}>Add sample posts</button>
            {seedNote && <p>{seedNote}</p>}
          </div>
        )}
        <footer className="account">
          <button type="button" className="account-email account-link" onClick={onAccount}>Signed in as {email}</button>
          <div className="account-actions">
            {ai && <button type="button" className="link-btn" onClick={onAssistants}>Assistants</button>}
            <button type="button" className="link-btn" onClick={onSignOut}>Sign out</button>
          </div>
        </footer>
      </main>
    </div>
  )
}
