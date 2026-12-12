import { useEffect, useState } from "react"
import { useAccount, useEngineStatus } from "./account.tsx"
import { ago } from "./ago.ts"
import type { ListEntry } from "./local/store.ts"
import { StatusBanner } from "./StatusBanner.tsx"

/** Every post on this device, which the sync engine keeps in step with the server. */
export const PostsList = ({ onOpen, onInbox, onAssistants, email, onSignOut }: {
  onOpen: (postId: string) => void
  onInbox: () => void
  onAssistants: () => void
  email: string
  onSignOut: () => void
}) => {
  const { store, engine } = useAccount()
  const status = useEngineStatus()
  const [rows, setRows] = useState<ReadonlyArray<ListEntry> | null>(null)
  const [waiting, setWaiting] = useState(0)
  const connection = status.connection

  useEffect(() => {
    const refresh = () => void store.list().then(setRows)
    const refreshInbox = () => void store.fragments().then((all) => setWaiting(all.filter((f) => f.usedIn === null).length))
    refresh()
    refreshInbox()
    const stop = store.subscribe(refresh)
    const stopInbox = store.subscribeFragments(refreshInbox)
    void engine.syncNow()
    return () => {
      stop()
      stopInbox()
    }
  }, [store, engine])

  const create = async () => onOpen(await store.create())

  const remove = async (row: ListEntry) => {
    if (!confirm(`Delete “${row.title || "Untitled"}”? This can't be undone.`)) return
    await store.remove(row.postId)
    engine.kick()
  }

  return (
    <div className="app">
      <div className="chrome">
        <header className="topbar">
          <span className="brand">PocketPress</span>
          <div className="topbar-actions">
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
          <h1>Posts</h1>
          <button type="button" className="primary-btn new-post" onClick={() => void create()}>+ New post</button>
        </div>
        {rows === null ? null : rows.length === 0 ? (
          <p className="posts-empty">No posts yet. Start one with “New post”.</p>
        ) : (
          <ul className="posts-list">
            {rows.map((row) => (
              <li key={row.postId}>
                <button type="button" className="post-open" onClick={() => onOpen(row.postId)}>
                  <span className={`post-title${row.title ? "" : " is-untitled"}`}>{row.title || "Untitled"}</span>
                  {row.excerpt && <span className="post-excerpt">{row.excerpt}</span>}
                  <span className="post-meta">
                    {ago(row.updatedAt)}
                    {row.unsynced && <> · {connection === "online" ? "syncing" : "on this device only"}</>}
                  </span>
                </button>
                <button type="button" className="post-delete" aria-label={`Delete ${row.title || "Untitled"}`} onClick={() => void remove(row)}>Delete</button>
              </li>
            ))}
          </ul>
        )}
        <footer className="account">
          <span className="account-email">Signed in as {email}</span>
          <div className="account-actions">
            <button type="button" className="link-btn" onClick={onAssistants}>Assistants</button>
            <button type="button" className="link-btn" onClick={onSignOut}>Sign out</button>
          </div>
        </footer>
      </main>
    </div>
  )
}
