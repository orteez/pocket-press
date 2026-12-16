import { useEffect, useMemo, useRef, useState } from "react"
import { useAccount, useEngineStatus } from "./account.tsx"
import { ago, useMinute } from "./ago.ts"
import { fragmentUnsynced, type FragmentRecord } from "./local/store.ts"
import { StatusBanner } from "./StatusBanner.tsx"
import { undoable } from "./Toast.tsx"
import { lastRows, useScrollRestore } from "./useScrollRestore.ts"

/**
 * Fragments waiting to be shaped into posts. Tap one to edit it; select some and "Start a post"
 * puts them, oldest first, into a new draft and takes them out of the inbox.
 */
export const Inbox = ({ onBack, onCapture, onEdit, onOpenPost }: {
  onBack: () => void
  onCapture: () => void
  onEdit: (fragmentId: string) => void
  onOpenPost: (postId: string) => void
}) => {
  const { store, engine, email } = useAccount()
  const status = useEngineStatus()
  const [readRows, writeRows] = lastRows<ReadonlyArray<FragmentRecord>>(store, "fragments")
  const [stored, setFragments] = useState<ReadonlyArray<FragmentRecord> | null>(readRows)
  /** Fragments deleted a moment ago: gone from view, still in the store until the Undo runs out. */
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set())
  const fragments = useMemo(() => (stored && hidden.size > 0 ? stored.filter((f) => !hidden.has(f.fragmentId)) : stored), [stored, hidden])
  const [titles, setTitles] = useState<ReadonlyMap<string, string>>(new Map())
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())

  useEffect(() => {
    const refresh = () => {
      void store.fragments().then((all) => {
        writeRows(all)
        setFragments(all)
        // Forget selections of fragments that went away (deleted or used on another phone).
        setSelected((s) => new Set([...s].filter((id) => all.some((f) => f.fragmentId === id && f.usedIn === null))))
      })
      void store.list().then((posts) => setTitles(new Map(posts.map((p) => [p.postId, p.title || "Untitled"]))))
    }
    refresh()
    const stopF = store.subscribeFragments(refresh)
    const stopP = store.subscribe(refresh)
    void engine.syncNow()
    return () => {
      stopF()
      stopP()
    }
  }, [store, engine])

  useScrollRestore(`inbox.${email}`, fragments !== null)
  const waiting = fragments?.filter((f) => f.usedIn === null) ?? []
  const used = fragments?.filter((f) => f.usedIn !== null) ?? []

  const toggle = (id: string) =>
    setSelected((s) => {
      const next = new Set(s)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const starting = useRef(false)
  useMinute()
  const startPost = async () => {
    if (starting.current) return // a double tap must make one post
    starting.current = true
    try {
      const postId = await store.startPostFromFragments([...selected])
      engine.kick()
      onOpenPost(postId)
    } finally {
      starting.current = false
    }
  }

  /** Gone at once; the real delete (which syncs as a tombstone) waits for the Undo to run out. */
  const remove = (ids: ReadonlyArray<string>) => {
    const drop = (set: ReadonlySet<string>, on: boolean) => {
      const next = new Set(set)
      for (const id of ids) on ? next.add(id) : next.delete(id)
      return next
    }
    setHidden((h) => drop(h, true))
    setSelected(new Set())
    undoable({
      key: ids.join(),
      message: ids.length === 1 ? "Fragment deleted" : `${ids.length} fragments deleted`,
      undo: () => setHidden((h) => drop(h, false)),
      commit: async () => {
        for (const id of ids) await store.removeFragment(id)
        engine.kick()
        setHidden((h) => drop(h, false))
      }
    })
  }

  const meta = (f: FragmentRecord) => (
    <span className="post-meta">
      {ago(f.createdAt)}
      {fragmentUnsynced(f) && <> · {status.connection === "online" ? "syncing" : "on this device only"}</>}
    </span>
  )

  return (
    <div className="app">
      <div className="chrome">
        <header className="topbar">
          <button type="button" className="back-btn" onClick={onBack}>‹ Posts</button>
          <div className="topbar-actions">
            <span className={`sync-dot is-${status.connection}`} />
          </div>
        </header>
        <StatusBanner status={status} />
      </div>
      <main className="page inbox">
        <div className="posts-head">
          <h1>Inbox</h1>
          <button type="button" className="primary-btn new-post" onClick={onCapture}>+ Jot</button>
        </div>
        {fragments === null ? null : waiting.length === 0 ? (
          <p className="posts-empty">Nothing waiting. Jot down a thought, then turn a few into a post.</p>
        ) : (
          <>
            <p className="inbox-hint">Select fragments to start a post from them.</p>
            <ul className="fragment-list">
              {waiting.map((f) => (
                <li key={f.fragmentId} className={selected.has(f.fragmentId) ? "is-selected" : ""}>
                  <label className="fragment-pick">
                    <input type="checkbox" checked={selected.has(f.fragmentId)} onChange={() => toggle(f.fragmentId)}
                      aria-label={`Select “${f.text.slice(0, 40)}”`} />
                  </label>
                  <button type="button" className="fragment-open" onClick={() => onEdit(f.fragmentId)}>
                    <span className="fragment-text">{f.text}</span>
                    {meta(f)}
                  </button>
                  <button type="button" className="post-delete" aria-label={`Delete “${f.text.slice(0, 40)}”`} onClick={() => remove([f.fragmentId])}>Delete</button>
                </li>
              ))}
            </ul>
          </>
        )}
        {used.length > 0 && (
          <details className="used-fragments">
            <summary>Used in posts ({used.length})</summary>
            <ul className="fragment-list">
              {used.map((f) => (
                <li key={f.fragmentId}>
                  <div className="fragment-open is-used">
                    <span className="fragment-text">{f.text}</span>
                    <span className="post-meta">
                      In <button type="button" className="inline-link" onClick={() => onOpenPost(f.usedIn!)}>{titles.get(f.usedIn!) ?? "a deleted post"}</button>
                    </span>
                  </div>
                  <button type="button" className="post-delete" aria-label={`Delete “${f.text.slice(0, 40)}”`} onClick={() => remove([f.fragmentId])}>Delete</button>
                </li>
              ))}
            </ul>
          </details>
        )}
      </main>
      {selected.size > 0 && (
        <div className="selection-bar">
          <button type="button" className="secondary-btn" onClick={() => remove([...selected])}>Delete</button>
          <button type="button" className="primary-btn" onClick={() => void startPost()}>
            Start a post ({selected.size})
          </button>
        </div>
      )}
    </div>
  )
}
