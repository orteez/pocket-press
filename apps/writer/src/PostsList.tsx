import { useEffect, useState } from "react"
import { useAccount, useEngineStatus } from "./account.tsx"
import type { ListEntry } from "./local/store.ts"
import { StatusBanner } from "./StatusBanner.tsx"

const ago = (iso: string): string => {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000)
  if (s < 60) return "just now"
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} d ago`
  return new Date(iso).toLocaleDateString()
}

/** Every post on this device, which the sync engine keeps in step with the server. */
export const PostsList = ({ onOpen, onAssistants, email, onSignOut }: {
  onOpen: (postId: string) => void
  onAssistants: () => void
  email: string
  onSignOut: () => void
}) => {
  const { store, engine } = useAccount()
  const status = useEngineStatus()
  const [rows, setRows] = useState<ReadonlyArray<ListEntry> | null>(null)
  const connection = status.connection

  useEffect(() => {
    const refresh = () => void store.list().then(setRows)
    refresh()
    const stop = store.subscribe(refresh)
    void engine.syncNow()
    return stop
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
