import type { ReportView } from "@pocketpress/schema"
import { useEffect, useState } from "react"
import { api, AuthProblem } from "./api.ts"
import { ago } from "./ago.ts"

const REASON: Record<ReportView["reason"], string> = {
  copyright: "Copyright", illegal: "Illegal or harms children", abuse: "Harassment or hate", spam: "Spam or scam", other: "Other"
}

/** Admins: what readers have reported, and the switch that takes a blog off the web. */
export const ReportsScreen = ({ onBack }: { onBack: () => void }) => {
  const [reports, setReports] = useState<ReadonlyArray<ReportView> | null>(null)
  const [admin, setAdmin] = useState<boolean | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [showDone, setShowDone] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)

  const load = () =>
    api.listReports().then(
      (list) => { setAdmin(list !== null); setReports(list ?? []) },
      () => setError("Can't reach the server. Connect to see reports.")
    )
  useEffect(() => { void load() }, [])

  const act = async (id: string, f: () => Promise<void>) => {
    setBusy(id)
    setError(null)
    try { await f(); await load() }
    catch (err) { setError(err instanceof AuthProblem ? err.message : "Can't reach the server. Try again.") }
    finally { setBusy(null) }
  }

  const open = reports?.filter((r) => r.resolvedAt === undefined) ?? []
  const done = reports?.filter((r) => r.resolvedAt !== undefined) ?? []
  const card = (r: ReportView) => (
    <li key={r.reportId} className="report-card">
      <div className="report-head">
        <strong>{r.handle}</strong>{r.postSlug ? <span className="muted"> /{r.postSlug}</span> : null}
        <span className="menu-hint">{REASON[r.reason]} · {ago(r.createdAt)}</span>
      </div>
      {r.takenDown && <p className="report-down">This blog is taken down.</p>}
      {r.details && <p className="report-details">{r.details}</p>}
      {r.contact && <p className="muted">Contact: {r.contact}</p>}
      <div className="export-row">
        <button type="button" className={r.takenDown ? "secondary-btn" : "secondary-btn danger-text"} disabled={busy === r.reportId}
          onClick={() => void act(r.reportId, () => api.takeDown(r.handle, !r.takenDown))}>
          {r.takenDown ? "Put the blog back" : "Take the blog down"}
        </button>
        {r.resolvedAt === undefined && (
          <button type="button" className="secondary-btn" disabled={busy === r.reportId} onClick={() => void act(r.reportId, () => api.resolveReport(r.reportId))}>
            Mark handled
          </button>
        )}
      </div>
    </li>
  )

  return (
    <div className="app">
      <div className="chrome">
        <header className="topbar">
          <button type="button" className="back-btn" onClick={onBack}>‹ Account</button>
        </header>
      </div>
      <main className="page reports-screen">
        <h1>Reports</h1>
        {error && <p className="form-error" role="alert">{error}</p>}
        {admin === false ? <p className="account-note">Only an admin can see reports.</p> : reports === null ? null : <>
          <p className="account-note">Taking a blog down shows readers a "no longer available" page. The writer's drafts and account are untouched, and you can put it back at any time.</p>
          {open.length === 0 ? <p className="account-note">Nothing waiting.</p> : <ul className="report-list">{open.map(card)}</ul>}
          {done.length > 0 && (
            <button type="button" className="link-btn" onClick={() => setShowDone((s) => !s)}>{showDone ? "Hide" : "Show"} {done.length} handled</button>
          )}
          {showDone && <ul className="report-list">{done.map(card)}</ul>}
        </>}
      </main>
    </div>
  )
}
