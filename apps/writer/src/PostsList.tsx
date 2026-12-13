import { tagSlug, type Publication } from "@pocketpress/schema"
import { useEffect, useMemo, useState } from "react"
import { useConfirm } from "./Confirm.tsx"
import { api } from "./api.ts"
import { useAccount, useEngineStatus } from "./account.tsx"
import { ago } from "./ago.ts"
import type { ListEntry } from "./local/store.ts"
import { StatusBanner } from "./StatusBanner.tsx"

/** Every post on this device, which the sync engine keeps in step with the server. */
export const PostsList = ({ onOpen, onInbox, onAssistants, onBlog, email, onSignOut }: {
  onOpen: (postId: string) => void
  onInbox: () => void
  onAssistants: () => void
  onBlog: () => void
  email: string
  onSignOut: () => void
}) => {
  const [ask, confirmSheet] = useConfirm()
  const { store, engine } = useAccount()
  const status = useEngineStatus()
  const [rows, setRows] = useState<ReadonlyArray<ListEntry> | null>(null)
  const [waiting, setWaiting] = useState(0)
  const [filter, setFilter] = useState<string | null>(null)
  /** Published posts by id, when the server could be asked. */
  const [published, setPublished] = useState<ReadonlyMap<string, Publication>>(new Map())
  const connection = status.connection

  useEffect(() => {
    const refresh = () => void store.list().then(setRows)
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

  const create = async () => onOpen(await store.create())

  /** Every tag in use, most used first. */
  const allTags = useMemo(() => {
    const count = new Map<string, { tag: string; n: number }>()
    for (const r of rows ?? []) for (const t of r.tags) {
      const k = tagSlug(t)
      count.set(k, { tag: count.get(k)?.tag ?? t, n: (count.get(k)?.n ?? 0) + 1 })
    }
    return [...count.entries()].sort((a, b) => b[1].n - a[1].n || a[0].localeCompare(b[0])).map(([slug, { tag }]) => ({ slug, tag }))
  }, [rows])
  const shown = filter === null ? rows : rows?.filter((r) => r.tags.some((t) => tagSlug(t) === filter)) ?? null
  useEffect(() => {
    if (filter !== null && !allTags.some((t) => t.slug === filter)) setFilter(null)
  }, [allTags, filter])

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
        {allTags.length > 0 && (
          <div className="tag-filter" role="toolbar" aria-label="Filter by tag">
            <button type="button" className={filter === null ? "is-on" : ""} aria-pressed={filter === null} onClick={() => setFilter(null)}>All</button>
            {allTags.map(({ slug, tag }) => (
              <button key={slug} type="button" className={filter === slug ? "is-on" : ""} aria-pressed={filter === slug}
                onClick={() => setFilter(filter === slug ? null : slug)}>#{tag}</button>
            ))}
          </div>
        )}
        {rows === null || shown === null ? null : rows.length === 0 ? (
          <p className="posts-empty">No posts yet. Start one with “New post”.</p>
        ) : (
          <ul className="posts-list">
            {shown.map((row) => (
              <li key={row.postId}>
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
                <button type="button" className="post-delete" aria-label={`Delete ${row.title || "Untitled"}`} onClick={() => void remove(row)}>Delete</button>
              </li>
            ))}
          </ul>
        )}
        <footer className="account">
          <span className="account-email">Signed in as {email}</span>
          <div className="account-actions">
            <button type="button" className="link-btn" onClick={onBlog}>Blog</button>
            <button type="button" className="link-btn" onClick={onAssistants}>Assistants</button>
            <button type="button" className="link-btn" onClick={onSignOut}>Sign out</button>
          </div>
        </footer>
      </main>
      {confirmSheet}
    </div>
  )
}
