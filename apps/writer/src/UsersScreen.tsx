import type { AdminUser, AuditEntry } from "@pocketpress/schema"
import { useEffect, useState } from "react"
import { GHOST_PREFIX } from "./account.tsx"
import { api, AuthProblem } from "./api.ts"
import { LocalStore } from "./local/store.ts"
import { ago } from "./ago.ts"
import { lsRemove } from "./safeStorage.ts"

/** The owner's god mode: everyone with an account, a way to look at an account as they see it (read-only, logged), and the log. */
export const UsersScreen = ({ onBack }: { onBack: () => void }) => {
  const [owner, setOwner] = useState<boolean | null>(null)
  const [query, setQuery] = useState("")
  const [users, setUsers] = useState<ReadonlyArray<AdminUser> | null>(null)
  const [audit, setAudit] = useState<ReadonlyArray<AuditEntry> | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    api.access().then(
      ({ owner: yes }) => {
        if (!live) return
        setOwner(yes)
        if (yes) void api.listAudit().then((a) => live && setAudit(a), () => {})
      },
      () => live && setError("Can't reach the server. Connect to use god mode.")
    )
    return () => { live = false }
  }, [])

  useEffect(() => {
    if (!owner) return
    let live = true
    const timer = window.setTimeout(() => {
      api.listUsers(query).then((u) => live && setUsers(u), (e) => live && setError(e instanceof AuthProblem ? e.message : "Can't reach the server."))
    }, query === "" ? 0 : 200)
    return () => { live = false; window.clearTimeout(timer) }
  }, [owner, query])

  const ghost = async (email: string) => {
    setBusy(true)
    setError(null)
    try {
      // Start from nothing: a copy left by an earlier view of the same account is never shown.
      await LocalStore.destroy(`${GHOST_PREFIX}${email}`).catch(() => {})
      await api.startGhost(email)
      // A clean start as them: forget the owner's cached identity so their own list isn't shown first.
      lsRemove("pp.me")
      window.location.assign("/")
    } catch (err) {
      setError(err instanceof AuthProblem ? err.message : "Can't reach the server. Try again.")
      setBusy(false)
      setPending(null)
    }
  }

  return (
    <div className="app">
      <div className="chrome">
        <header className="topbar">
          <button type="button" className="back-btn" onClick={onBack}>‹ Account</button>
        </header>
      </div>
      <main className="page users-screen">
        <h1>God mode</h1>
        {error && <p className="form-error" role="alert">{error}</p>}
        {owner === false ? <p className="account-note">Only the owner can use this.</p> : owner === null ? null : <>
          <p className="account-note">Look at an account exactly as its owner sees it. It's read-only, lasts an hour at most, and every start and exit is logged below. Use it to fix a problem someone asked you about.</p>
          <label className="field">
            <span>Find an account</span>
            <input type="search" inputMode="email" autoCapitalize="none" autoCorrect="off" placeholder="Part of an email" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
          {users === null ? null : users.length === 0 ? <p className="account-note">No one matches.</p> : (
            <ul className="user-list">
              {users.map((u) => (
                <li key={u.email} className="user-row">
                  <div className="user-text">
                    <span className="user-email">{u.email}</span>
                    <span className="menu-hint">{u.owner ? "owner · " : u.admin ? "admin · " : ""}joined {ago(u.createdAt)}</span>
                  </div>
                  {u.owner ? null : pending === u.email ? (
                    <div className="user-confirm">
                      <button type="button" className="secondary-btn" disabled={busy} onClick={() => setPending(null)}>Cancel</button>
                      <button type="button" className="primary-btn" disabled={busy} onClick={() => void ghost(u.email)}>{busy ? "Opening…" : "View, read-only"}</button>
                    </div>
                  ) : (
                    <button type="button" className="secondary-btn" onClick={() => setPending(u.email)}>View as</button>
                  )}
                </li>
              ))}
            </ul>
          )}
          <h2 className="section-title">Log</h2>
          {audit === null ? null : audit.length === 0 ? <p className="account-note">Nothing yet.</p> : (
            <ul className="audit-list">
              {audit.map((e, i) => (
                <li key={i}>{e.actor} {e.action === "ghost_start" ? "started viewing" : "stopped viewing"} {e.target ?? "—"} <span className="menu-hint">{ago(e.at)}</span></li>
              ))}
            </ul>
          )}
        </>}
      </main>
    </div>
  )
}
