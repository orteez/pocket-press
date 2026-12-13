import type { Blog } from "@pocketpress/schema"
import { useEffect, useState } from "react"
import { useAccount } from "./account.tsx"
import { api } from "./api.ts"
import { BlogForm } from "./BlogForm.tsx"
import { SeriesManager } from "./SeriesManager.tsx"

type Load = { kind: "loading" } | { kind: "offline" } | { kind: "ready"; blog: Blog | null }

/** The writer's blog: name, address, about line and default theme. */
export const BlogScreen = ({ onBack }: { onBack: () => void }) => {
  const { email } = useAccount()
  const [load, setLoad] = useState<Load>({ kind: "loading" })
  const [saved, setSaved] = useState(false)

  const fetchBlog = () => {
    setLoad({ kind: "loading" })
    api.getBlog().then((blog) => setLoad({ kind: "ready", blog }), () => setLoad({ kind: "offline" }))
  }
  useEffect(fetchBlog, [])

  return (
    <div className="app">
      <div className="chrome">
        <header className="topbar">
          <button type="button" className="back-btn" onClick={onBack}>‹ Posts</button>
        </header>
      </div>
      <main className="page blog-settings">
        <h1>Your blog</h1>
        {load.kind === "loading" ? <p className="loading-note">Loading…</p>
        : load.kind === "offline" ? (
          <>
            <p className="lede">Blog settings need a connection.</p>
            <button type="button" className="secondary-btn" onClick={fetchBlog}>Try again</button>
          </>
        ) : (
          <>
            {load.blog ? (
              <p className="lede">Readers find it at <a href={load.blog.url} target="_blank" rel="noopener">{load.blog.url.replace(/^https?:\/\//, "")}</a>. Its feed is at <code>/feed.xml</code>.</p>
            ) : (
              <p className="lede">Set up where your posts go when you publish them. Nothing is public until you publish a post.</p>
            )}
            <BlogForm key={load.blog?.handle ?? "new"} blog={load.blog} email={email}
              onSaved={(blog) => {
                setLoad({ kind: "ready", blog })
                setSaved(true)
              }} />
            {saved && <p className="notice" role="status">Saved.</p>}
            {load.blog && <SeriesManager />}
          </>
        )}
      </main>
    </div>
  )
}
