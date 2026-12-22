import { useEffect, useRef, useState } from "react"
import { useAccount, useEngineStatus } from "../account.tsx"
import type { LocalStore } from "../local/store.ts"
import { importFiles, type Report } from "./files.ts"
import { ImportProblem } from "./unzip.ts"

/** The last import's report, so it's still there after going to look at a post. */
const reports = new WeakMap<LocalStore, Report>()

const posts = (n: number) => (n === 1 ? "1 post" : `${n.toLocaleString()} posts`)

/** Choose files, then what came of it: how many posts, which to check, and what wasn't imported. */
export const ImportPanel = ({ onImported }: { onImported: () => void }) => {
  const { store, engine } = useAccount()
  const status = useEngineStatus()
  const input = useRef<HTMLInputElement>(null)
  const [report, setReport] = useState(() => reports.get(store))
  const [progress, setProgress] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  /** Imported posts the server doesn't have yet: all of them, until this device's copy says otherwise. */
  const [waiting, setWaiting] = useState(report?.posts.length ?? 0)

  useEffect(() => {
    if (!report) return
    let live = true
    const left = new Set(report.posts.map((p) => p.postId))
    const check = async (ids: ReadonlyArray<string>) => {
      for (const id of ids) {
        if (!left.has(id)) continue
        const r = await store.getAny(id)
        if (!r || r.synced.serverEpoch !== null) left.delete(id)
      }
      if (live) setWaiting(left.size)
    }
    const stop = store.subscribe((ids) => void check(ids).catch(() => {}))
    void check([...left]).catch(() => {})
    return () => {
      live = false
      stop()
    }
  }, [report, store])

  const read = async (files: ReadonlyArray<File>) => {
    setProblem(null)
    setReport(undefined)
    setProgress("Reading…")
    try {
      const next = await importFiles(store, files, (done, total) => setProgress(`Reading ${done.toLocaleString()} of ${total.toLocaleString()}…`))
      reports.set(store, next)
      setWaiting(next.posts.length)
      setReport(next)
      onImported()
      engine.kick()
    } catch (error) {
      setProblem(error instanceof ImportProblem ? error.message : "Couldn't import those files. Nothing was added.")
    } finally {
      setProgress(null)
    }
  }

  const check = report?.posts.filter((p) => p.notes.length > 0) ?? []
  return (
    <section aria-label="Import">
      <p className="account-note">Choose Markdown files (.md), or a zip of them such as your own export. They become new drafts: nothing is published, and the posts you have stay as they are.</p>
      {/* No `accept`: phones that don't know .md would grey the files out. What isn't Markdown is turned away with a reason. */}
      <input ref={input} type="file" multiple hidden onChange={(e) => {
        const files = [...e.target.files ?? []]
        e.target.value = "" // so the same file can be chosen again
        if (files.length > 0) void read(files)
      }} />
      <div className="export-row">
        <button type="button" className="secondary-btn" disabled={progress !== null} onClick={() => input.current?.click()}>Choose files</button>
      </div>
      <div role="status">
        {progress && <p className="account-note">{progress}</p>}
        {report && <p className="account-note"><strong>{posts(report.posts.length)} imported{report.posts.length === 0 ? "" : report.posts.length === 1 ? " as a draft" : " as drafts"}.</strong>
          {report.here.length > 0 && ` ${posts(report.here.length)} skipped: already here, and left as ${report.here.length === 1 ? "it is" : "they are"}.`}
          {report.others > 0 && ` ${report.others.toLocaleString()} other ${report.others === 1 ? "file" : "files"} in the zip left out.`}</p>}
        {report && report.posts.length > 0 && <p className="account-note">{waiting === 0 ? "All saved to the server."
          : `${(report.posts.length - waiting).toLocaleString()} of ${report.posts.length.toLocaleString()} saved to the server. ${status.refusedReason ?? (status.connection === "offline" ? "The rest are on this device and go when it's reachable." : "You can carry on writing.")}`}</p>}
      </div>
      {problem && <p className="form-error" role="alert">{problem}</p>}
      {report && report.failed.length > 0 && <>
        <p className="account-note"><strong>Not imported</strong></p>
        <ul>{report.failed.map((f, i) => <li key={i} className="account-note">{f.name}: {f.reason}</li>)}</ul>
      </>}
      {check.length > 0 && <>
        <p className="account-note"><strong>{posts(check.length)} to check</strong></p>
        <ul>{check.map((p) => <li key={p.postId} className="account-note">{p.title}: {p.notes.join(" ")}</li>)}</ul>
      </>}
    </section>
  )
}
