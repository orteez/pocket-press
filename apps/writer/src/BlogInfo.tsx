import type { Blog, Publication, Series } from "@pocketpress/schema"
import { useEffect, useState } from "react"
import { useAccount } from "./account.tsx"
import { api } from "./api.ts"
import { ago } from "./ago.ts"
import { copyText } from "./postText.ts"

/** Where the blog lives and how it's doing: addresses to copy, a few numbers, and what's published. */
export const BlogInfo = ({ blog }: { blog: Blog }) => {
  const { store } = useAccount()
  const [published, setPublished] = useState<ReadonlyArray<Publication> | null>(null)
  const [series, setSeries] = useState<ReadonlyArray<Series> | null>(null)
  /** postId -> latest draft version on this device, to spot edits that aren't published. */
  const [drafts, setDrafts] = useState<ReadonlyMap<string, number>>(new Map())
  const [copied, setCopied] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    api.listPublished().then((p) => live && setPublished(p), () => {})
    api.listSeries().then((s) => live && setSeries(s), () => {})
    void store.all().then((all) => live && setDrafts(new Map(all.flatMap((r) => (r.deleted || r.synced.remoteVersion === null ? [] : [[r.postId, r.synced.remoteVersion] as const])))))
    return () => { live = false }
  }, [store])

  const feed = `${blog.url.replace(/\/$/, "")}/feed.xml`
  const copy = async (key: string, text: string) => {
    if (await copyText(text)) {
      setCopied(key)
      window.setTimeout(() => setCopied((c) => (c === key ? null : c)), 1800)
    }
  }
  const row = (key: string, label: string, url: string, copyLabel: string) => (
    <div className="info-row">
      <div className="info-main">
        <span className="info-label">{label}</span>
        <a className="info-url" href={url} target="_blank" rel="noopener">{url.replace(/^https?:\/\//, "")}</a>
      </div>
      <button type="button" className="secondary-btn info-copy" aria-label={copyLabel} onClick={() => void copy(key, url)}>{copied === key ? "Copied" : "Copy"}</button>
    </div>
  )

  const live = [...(published ?? [])].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
  const tags = new Set(live.flatMap((p) => p.tags))
  const lastUpdate = live.map((p) => p.updatedAt).sort().at(-1)
  const unpublishedEdits = (p: Publication) => (drafts.get(p.postId) ?? 0) > p.draftVersion

  return (
    <section className="blog-info" aria-label="Blog overview">
      {row("address", "Address", blog.url, "Copy blog link")}
      {row("feed", "RSS feed", feed, "Copy feed link")}
      <div className="stats">
        <div className="stat"><span className="stat-value">{published ? live.length : "–"}</span><span className="stat-label">{live.length === 1 ? "post" : "posts"} live</span></div>
        <div className="stat"><span className="stat-value">{series ? series.filter((s) => s.postCount > 0).length : "–"}</span><span className="stat-label">series</span></div>
        <div className="stat"><span className="stat-value">{published ? tags.size : "–"}</span><span className="stat-label">{tags.size === 1 ? "tag" : "tags"}</span></div>
        <div className="stat"><span className="stat-value stat-small">{lastUpdate ? ago(lastUpdate) : "–"}</span><span className="stat-label">last published</span></div>
      </div>
      {published && live.length === 0 && <p className="account-note">Nothing is published yet. Open a post and tap Publish.</p>}
      {live.length > 0 && (
        <>
          <h2 className="section-title">Published</h2>
          <ul className="published-list">
            {live.map((p) => (
              <li key={p.postId}>
                <a href={p.url} target="_blank" rel="noopener">
                  <span className="published-title">{p.title || "Untitled"}</span>
                  <span className="published-meta">
                    {new Date(p.publishedAt).toLocaleDateString(undefined, { dateStyle: "medium" })}
                    {unpublishedEdits(p) && <span className="post-badge is-edits">Unpublished edits</span>}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}
