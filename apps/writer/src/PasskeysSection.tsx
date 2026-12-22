import type { Passkey } from "@pocketpress/schema"
import { useEffect, useState } from "react"
import { useAccount } from "./account.tsx"
import { AuthProblem } from "./api.ts"
import { useConfirm } from "./Confirm.tsx"
import { addPasskey, listPasskeys, removePasskey } from "./passkeys.ts"
import { passkeysSupported } from "./passkeySupport.ts"

const when = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" })
/** A first guess at a name; the writer can change it. */
const deviceName = () => /iPhone|iPad|Android|Mac|Windows|Linux/.exec(navigator.userAgent)?.[0] ?? "This device"

/** The passkeys that can sign in to this account. In god mode they can only be looked at. */
export const PasskeysSection = () => {
  const { email, ghost } = useAccount()
  const [ask, confirmSheet] = useConfirm()
  const [passkeys, setPasskeys] = useState<ReadonlyArray<Passkey> | null>(null)
  const [name, setName] = useState(deviceName)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    listPasskeys().then(setPasskeys, () => setError("Can't reach the server. Connect to manage passkeys."))
  }, [])

  /** Do something on the server, then show the list as it is there now. */
  const change = async (act: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try {
      await act()
      setPasskeys(await listPasskeys())
    } catch (err) {
      setError(err instanceof AuthProblem ? err.message : "Can't reach the server. Try again.")
    } finally {
      setBusy(false)
    }
  }

  const remove = async (p: Passkey) => {
    if (!(await ask({
      title: `Remove “${p.name}”?`, action: "Remove",
      message: "It can't sign in any more. Devices already signed in stay signed in. Your phone or password manager may keep its own copy; delete that there."
    }))) return
    await change(() => removePasskey(p.passkeyId))
  }

  return (
    <section aria-labelledby="passkeys-title">
      <h2 className="section-title" id="passkeys-title">Passkeys</h2>
      <p className="account-note">Sign in with your fingerprint, face or screen lock instead of an email link. The link keeps working too. Setting or resetting your password removes your passkeys.</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      {passkeys && passkeys.length > 0 && (
        <ul className="token-list">
          {passkeys.map((p) => (
            <li key={p.passkeyId}>
              <div>
                <span className="token-name">{p.name}</span>
                <span className="post-meta">Added {when(p.createdAt)} · {p.lastUsedAt ? `last used ${when(p.lastUsedAt)}` : "never used"}</span>
              </div>
              {!ghost && <button type="button" className="post-delete" aria-label={`Remove ${p.name}`} disabled={busy} onClick={() => void remove(p)}>Remove</button>}
            </li>
          ))}
        </ul>
      )}
      {ghost ? null : passkeysSupported() ? (
        <form onSubmit={(e) => { e.preventDefault(); void change(() => addPasskey(email, name.trim())) }}>
          <label className="field">
            <span>Name for a new passkey</span>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required />
          </label>
          <button type="submit" className="primary-btn" disabled={busy || !name.trim()}>Add a passkey</button>
        </form>
      ) : <p className="account-note">This browser can't make passkeys at this address.</p>}
      {confirmSheet}
    </section>
  )
}
