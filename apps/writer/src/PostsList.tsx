import type { StorageKind } from "@pocketpress/schema"
import { useEffect, useState } from "react"
import { newId } from "@pocketpress/editor"
import { api } from "./api.ts"
import { seedBlocks, seedTitle } from "./seed.ts"
import {
  createLocalPost, deleteConfirmed, forgetPost, isSeeded, loadIndex, markSeeded, mergePosts, pendingDeletes, type LocalPost
} from "./storage.ts"
import { StatusBanner } from "./StatusBanner.tsx"
import type { Connection } from "./sync.ts"

type Row = LocalPost & { onServer: boolean }

const ago = (iso: string): string => {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000)
  if (s < 60) return "just now"
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} d ago`
  return new Date(iso).toLocaleDateString()
}

/**
 * Very first run (no posts here or on the server): add the demo post so there's something to
 * swipe. It goes straight to the server, so a second phone finds it instead of making its own.
 * Only once per device, and never next to someone's real posts.
 */
const seedIfEmpty = async (serverCount: number): Promise<boolean> => {
  if (isSeeded()) return false
  if (serverCount > 0 || Object.keys(loadIndex()).length > 0) {
    markSeeded()
    return false
  }
  await api.sync(newId("p_"), {
    title: seedTitle,
    order: seedBlocks.map((b) => b.id),
    ops: seedBlocks.map((b) => ({ opId: newId("op_"), blockId: b.id, baseRev: 0, block: b }))
  })
  markSeeded()
  return true
}

export const PostsList = ({ onOpen, onAssistants, email, onSignOut }: {
  onOpen: (postId: string) => void
  onAssistants: () => void
  email: string
  onSignOut: () => void
}) => {
  const [rows, setRows] = useState<Array<Row>>(() => mergePosts(null))
  const [connection, setConnection] = useState<Connection>("connecting")
  const [storage, setStorage] = useState<StorageKind | null>(null)

  const refresh = async () => {
    try {
      const status = await api.status()
      setStorage(status.storage)
      // Finish deletes that failed while offline.
      await Promise.all(pendingDeletes().map((id) => api.removePost(id).then(() => deleteConfirmed(id))))
      let server = await api.listPosts()
      if (await seedIfEmpty(server.length)) server = await api.listPosts()
      setRows(mergePosts(server))
      setConnection("online")
    } catch {
      setRows(mergePosts(null))
      setConnection("offline")
    }
  }

  useEffect(() => {
    void refresh()
  }, [])

  const remove = async (row: Row) => {
    if (!confirm(`Delete “${row.title || "Untitled"}”? This can't be undone.`)) return
    forgetPost(row.postId)
    setRows((r) => r.filter((x) => x.postId !== row.postId))
    try {
      await api.removePost(row.postId)
      deleteConfirmed(row.postId)
    } catch {
      /* stays in the pending-delete list and is retried next time */
    }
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
        <StatusBanner status={{ connection, storage, pending: false }} />
      </div>
      <main className="page posts">
        <div className="posts-head">
          <h1>Posts</h1>
          <button type="button" className="primary-btn new-post" onClick={() => onOpen(createLocalPost())}>+ New post</button>
        </div>
        {rows.length === 0 ? (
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
                    {!row.onServer && connection === "online" && <> · on this device only</>}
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
