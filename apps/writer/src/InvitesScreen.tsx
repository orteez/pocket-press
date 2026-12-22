import type { Invite, InviteMade } from "@pocketpress/schema"
import { useEffect, useState } from "react"
import { emailTrouble } from "./adminCache.ts"
import { api, AuthProblem } from "./api.ts"
import { ago } from "./ago.ts"
import { copyText } from "./postText.ts"
import { undoable } from "./Toast.tsx"

const daysLeft = (iso: string) => Math.ceil((Date.parse(iso) - Date.now()) / 86_400_000)

const status = (i: Invite) =>
  i.usedAt !== undefined ? `Joined ${ago(i.usedAt)}` : daysLeft(i.expiresAt) <= 0 ? "Expired" : `Pending · ${daysLeft(i.expiresAt)} ${daysLeft(i.expiresAt) === 1 ? "day" : "days"} left`

/** Admins: who may sign up while PocketPress is by invitation. */
export const InvitesScreen = ({ onBack }: { onBack: () => void }) => {
  const [stored, setInvites] = useState<ReadonlyArray<Invite> | null>(null)
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set())
  const invites = stored && hidden.size > 0 ? stored.filter((i) => !hidden.has(i.inviteId)) : stored
  const [email, setEmail] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [justInvited, setJustInvited] = useState<InviteMade | null>(null)
  const [trouble, setTrouble] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const address = window.location.origin

  const [admin, setAdmin] = useState<boolean | null>(null)
  const load = () =>
    api.access().then(
      (access) => (setAdmin(access.admin), setTrouble(emailTrouble(access)), access.admin ? api.listInvites().then((l) => setInvites(l ?? [])) : undefined)
    ).catch(() => setError("Can't reach the server. Connect to manage invites."))
  useEffect(() => {
    void load()
  }, [])

  const invite = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    setCopied(false)
    try {
      const made = await api.createInvite(email.trim())
      setJustInvited(made)
      setEmail("")
      await load()
    } catch (err) {
      setJustInvited(null)
      setError(err instanceof AuthProblem ? err.message : "Can't reach the server. Try again.")
    } finally {
      setBusy(false)
    }
  }

  /** Gone at once; the invite is only cancelled on the server once the Undo runs out. */
  const revoke = (i: Invite) => {
    const show = () => setHidden((h) => new Set([...h].filter((x) => x !== i.inviteId)))
    setHidden((h) => new Set(h).add(i.inviteId))
    undoable({
      key: i.inviteId,
      message: `Invite for ${i.email} cancelled`,
      undo: show,
      commit: async () => {
        await api.revokeInvite(i.inviteId).catch(() => setError("Can't reach the server. Try again."))
        await load().catch(() => {})
        show()
      }
    })
  }

  return (
    <div className="app">
      <div className="chrome">
        <header className="topbar">
          <button type="button" className="back-btn" onClick={onBack}>‹ Account</button>
        </header>
      </div>
      <main className="page invites-screen">
        <h1>Invites</h1>
        {admin === null ? (error && <p className="form-error" role="alert">{error}</p>) : admin === false ? <p className="account-note">Only an admin can manage invites.</p> : <>
        <p className="account-note">PocketPress is by invitation. Someone you invite can create an account with that email, within 14 days. Anyone else is turned away.</p>
        <form onSubmit={(e) => void invite(e)}>
          <label className="field">
            <span>Email to invite</span>
            <input type="email" inputMode="email" autoComplete="off" autoCapitalize="none" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <button type="submit" className="primary-btn" disabled={busy}>{busy ? "Inviting…" : "Invite"}</button>
        </form>
        {error && <p className="form-error" role="alert">{error}</p>}
        {trouble && <p className="form-error" role="alert">{trouble}</p>}
        {justInvited && (
          <div className="invite-done" role="status">
            <p>
              <strong>{justInvited.email}</strong> is invited. {justInvited.emailed
                ? "We're emailing them an invitation. You can also send them this address:"
                : `${justInvited.emailed === false ? "We didn't email them this time. " : ""}Send them this address and ask them to sign in with that email:`}
            </p>
            <button type="button" className="secondary-btn" onClick={() => void copyText(address).then(setCopied)}>{copied ? "Copied" : `Copy ${address.replace(/^https?:\/\//, "")}`}</button>
          </div>
        )}
        <h2 className="section-title">All invites</h2>
        {invites === null ? null : invites.length === 0 ? (
          <p className="account-note">No invites yet.</p>
        ) : (
          <ul className="invite-list">
            {invites.map((i) => (
              <li key={i.inviteId}>
                <div className="invite-text">
                  <span className="invite-email">{i.email}</span>
                  <span className="invite-meta">{status(i)}</span>
                </div>
                {i.usedAt === undefined && <button type="button" className="link-btn" onClick={() => revoke(i)} aria-label={`Cancel invite for ${i.email}`}>Cancel</button>}
              </li>
            ))}
          </ul>
        )}
        </>}
      </main>
    </div>
  )
}
