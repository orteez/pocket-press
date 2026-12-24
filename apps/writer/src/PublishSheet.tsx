import { THEMES } from "@pocketpress/renderer"
import type { Blog, Publication, Series, ThemeId } from "@pocketpress/schema"
import { useEffect, useId, useRef, useState } from "react"
import { api, PublishProblem } from "./api.ts"
import { ago } from "./ago.ts"
import { BlogForm } from "./BlogForm.tsx"
import { copyText } from "./postText.ts"
import { ThemePicker } from "./ThemePicker.tsx"
import { undoable } from "./Toast.tsx"

type State =
  | { kind: "loading" }
  | { kind: "offline" }
  | { kind: "missing" }
  | { kind: "setup" }
  | { kind: "uploading"; count: number; problem?: string | undefined }
  | { kind: "ready"; blog: Blog; publication: Publication | null; version: number; series: ReadonlyArray<Series> }

/**
 * Publish, update or take down one post. Publishing snapshots what the server has, so the sheet
 * first makes sure this device's edits are there (`prepare`), then publishes exactly the version
 * it looked at: if another device changed the post meanwhile, the server says so instead.
 */
export const PublishSheet = ({ postId, email, prepare, pictures, onPublished }: {
  postId: string
  email: string
  /** Save and sync this post. False when it couldn't reach the server. */
  prepare: () => Promise<boolean>
  /** Pictures of this post still to upload, and a way to hear when that changes. */
  pictures: { waiting: () => Promise<{ count: number; problem?: string | undefined }>; subscribe: (f: () => void) => Promise<() => void> }
  onPublished: (p: Publication | null, blog: Blog) => void
}) => {
  const [state, setState] = useState<State>({ kind: "loading" })
  const [themeId, setThemeId] = useState<ThemeId | null>(null)
  const [seriesId, setSeriesId] = useState<string | null>(null)
  const [newTitle, setNewTitle] = useState("")
  const [optionsOpen, setOptionsOpen] = useState(false)
  const optionsId = useId()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** Set by a publish made while this sheet is open: the status line celebrates it. */
  const [live, setLive] = useState<"first" | "updated" | null>(null)
  const [copied, setCopied] = useState(false)
  const publishedTap = useRef(-Infinity)

  useEffect(() => {
    if (!copied) return
    const t = window.setTimeout(() => setCopied(false), 1500)
    return () => window.clearTimeout(t)
  }, [copied])

  const load = async () => {
    setState({ kind: "loading" })
    setError(null)
    if (!(await prepare())) return setState({ kind: "offline" })
    const uploading = await pictures.waiting()
    if (uploading.count > 0) return setState({ kind: "uploading", ...uploading })
    try {
      const [blog, published, draft] = await Promise.all([api.getBlog(), api.listPublished(), api.getPost(postId)])
      if (!draft) return setState({ kind: "missing" })
      if (!blog) return setState({ kind: "setup" })
      const publication = published.find((p) => p.postId === postId) ?? null
      const series = await api.listSeries()
      setThemeId(publication?.themeId ?? null)
      setSeriesId(publication?.seriesId ?? null)
      setState({ kind: "ready", blog, publication, version: draft.version, series })
    } catch {
      setState({ kind: "offline" })
    }
  }

  useEffect(() => {
    void load()
  }, [postId])

  // Waiting for pictures: carry on by itself once they're up.
  const uploadingNow = state.kind === "uploading"
  useEffect(() => {
    if (!uploadingNow) return
    let stop = () => {}
    let gone = false
    const check = async () => {
      const now = await pictures.waiting()
      if (gone) return
      if (now.count === 0) void load()
      else setState({ kind: "uploading", ...now })
    }
    void pictures.subscribe(() => void check()).then((s) => {
      if (gone) return s()
      stop = s
      void check()
    })
    return () => {
      gone = true
      stop()
    }
  }, [uploadingNow])

  if (state.kind === "loading") return <p className="sheet-note">Syncing…</p>
  if (state.kind === "offline") {
    return (
      <>
        <p className="sheet-note">You're offline. Publishing needs a connection; your post is saved on this device.</p>
        <button type="button" className="primary-btn" onClick={() => void load()}>Try again</button>
      </>
    )
  }
  if (state.kind === "missing") return <p className="sheet-note">This post hasn't reached the server yet. Give it a moment, then try again.</p>
  if (state.kind === "uploading") {
    return (
      <>
        <p className="sheet-note" role="status">{state.count === 1 ? "1 image is" : `${state.count} images are`} still uploading.</p>
        {state.problem && <p className="form-error" role="alert">{state.problem} Remove that picture to publish without it.</p>}
      </>
    )
  }
  if (state.kind === "setup") {
    return (
      <>
        <p className="sheet-note">First, name your blog and pick its address. You can change these later.</p>
        <BlogForm blog={null} email={email} compact onSaved={() => void load()} />
      </>
    )
  }

  const { blog, publication, version, series } = state
  const upToDate = publication !== null && publication.draftVersion === version && publication.themeId === themeId &&
    publication.seriesId === seriesId
  const chosenSeries = series.find((x) => x.seriesId === seriesId)?.title
  const coarse = matchMedia("(pointer: coarse)").matches
  const canShare = coarse && typeof navigator.share === "function"
  const run = async (f: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await f()
    } catch (err) {
      if (err instanceof PublishProblem && err.kind === "changed") {
        await load()
        setError(err.message)
      } else {
        setError(err instanceof PublishProblem ? err.message : "Couldn't reach the server. Try again.")
      }
    } finally {
      setBusy(false)
    }
  }
  const publish = () =>
    run(async () => {
      const p = await api.publish(postId, { expectedVersion: version, themeId, seriesId })
      setState({ ...state, publication: p })
      setLive(publication === null ? "first" : "updated")
      publishedTap.current = performance.now()
      onPublished(p, blog)
    })
  const linkFailed = () =>
    setError(`Couldn't copy the link. ${coarse ? "Press and hold" : "Select"} the address above to copy it.`)
  /** Called straight from the tap: the share sheet and the clipboard both insist on that. */
  const passOn = async (p: Publication) => {
    setError(null)
    if (canShare) {
      try {
        await navigator.share({ title: p.title, url: p.url })
      } catch (err) {
        // Closed by the writer, or a second tap while the share sheet is already open.
        if (!(err instanceof Error && (err.name === "AbortError" || err.name === "InvalidStateError"))) linkFailed()
      }
    } else if (await copyText(p.url)) {
      setCopied(true)
    } else {
      linkFailed()
    }
  }
  const primary = () => {
    if (busy) return
    if (!publication || !upToDate) return void publish()
    // A double tap on Publish must not go on to open the share sheet.
    if (performance.now() - publishedTap.current >= 600) void passOn(publication)
  }
  const addSeries = () =>
    run(async () => {
      const created = await api.createSeries({ title: newTitle.trim(), description: "" })
      setState({ ...state, series: [...series, created] })
      setSeriesId(created.seriesId)
      setNewTitle("")
    })
  const unpublish = () =>
    run(async () => {
      const was = publication
      await api.unpublish(postId)
      setLive(null)
      setState({ ...state, publication: null })
      onPublished(null, blog)
      if (!was) return
      // Same address: the server keeps the slug for this post.
      undoable({
        message: "Taken off your blog",
        undo: async () => {
          const back = await api.publish(postId, { expectedVersion: version, themeId: was.themeId ?? null, seriesId: was.seriesId ?? null })
          onPublished(back, blog)
          setState((now) => (now.kind === "ready" ? { ...now, publication: back } : now))
        }
      })
    })

  return (
    <div className="publish-sheet">
      <div className="publish-body">
        <p className={`sheet-note publish-status${upToDate && live ? " is-live" : ""}`} role="status">
          {publication === null
            ? <>Not published. It will appear on <strong>{blog.title}</strong>.</>
            : upToDate
            ? live === "first"
              ? <><strong>It's live</strong> on {blog.title}.</>
              : live === "updated"
              ? <><strong>Your changes are live.</strong></>
              : <>Published {ago(publication.publishedAt)}. Readers see the latest version.</>
            : publication.draftVersion === version
            ? <>Published {ago(publication.publishedAt)}. Your new options aren't live yet.</>
            : <>Published {ago(publication.publishedAt)}. You have changes readers don't see yet.</>}
        </p>
        {publication && (
          <a className="publish-link" href={publication.url} target="_blank" rel="noopener">
            <span className="sr-only">View post: </span>
            <span className="publish-url">{publication.url.replace(/^https?:\/\//, "")}</span>
            <span className="publish-arrow" aria-hidden="true"> ↗</span>
          </a>
        )}
        <button type="button" className="options-row" aria-expanded={optionsOpen} aria-controls={optionsId} onClick={() => setOptionsOpen(!optionsOpen)}>
          <span className="options-title">Options</span>
          <span className="options-summary">
            {THEMES[themeId ?? blog.themeId].name} theme{themeId === null && " (blog's)"} · {chosenSeries ? `Series: ${chosenSeries}` : "No series"}
            {!optionsOpen && newTitle.trim() && ` · “${newTitle.trim()}” not added yet`}
          </span>
        </button>
        <div id={optionsId} className="options-panel" hidden={!optionsOpen}>
          {optionsOpen && (
            <>
              <ThemePicker label="Theme for this post" value={themeId} onChange={setThemeId} inherit={blog.themeId} blogTitle={blog.title} blogDescription={blog.description} />
              <div className="field" role="radiogroup" aria-label="Series">
                Series
                <div className="chips theme-chips">
                  {[null, ...series.map((x) => x.seriesId)].map((id) => (
                    <span key={id ?? "none"} className={`chip${id === seriesId ? " is-active" : ""}`}>
                      <button type="button" className="chip-main" role="radio" aria-checked={id === seriesId} onClick={() => setSeriesId(id)}>
                        {id === null ? "None" : series.find((x) => x.seriesId === id)?.title}
                      </button>
                    </span>
                  ))}
                </div>
                <form className="series-new" onSubmit={(e) => {
                  e.preventDefault()
                  if (newTitle.trim() && !busy) void addSeries()
                }}>
                  <input aria-label="New series title" placeholder="New series…" maxLength={80} value={newTitle} onChange={(e) => setNewTitle(e.target.value)} />
                  <button type="submit" className="secondary-btn" disabled={busy || !newTitle.trim()}>Add</button>
                </form>
              </div>
            </>
          )}
        </div>
      </div>
      <div className="publish-actions">
        {error && <p className="form-error" role="alert">{error}</p>}
        {/* One button throughout, so focus stays on it. aria-disabled, not disabled, for the same reason. */}
        <button type="button" className="primary-btn" aria-disabled={busy || undefined} onClick={primary}>
          {busy ? "Working…" : publication === null ? "Publish" : !upToDate ? "Publish changes" : canShare ? "Share" : copied ? "Copied" : "Copy link"}
        </button>
        {publication && <button type="button" className="link-btn unpublish-btn" disabled={busy} onClick={() => void unpublish()}>Unpublish</button>}
        <span className="sr-only" role="status">{copied ? "Link copied" : ""}</span>
      </div>
    </div>
  )
}
