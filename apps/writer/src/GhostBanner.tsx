import { useEffect, useState } from "react"
import { api } from "./api.ts"
import { GHOST_PREFIX } from "./account.tsx"
import { LocalStore } from "./local/store.ts"
import { lsRemove } from "./safeStorage.ts"

/** Forget the view's local copy and prefs (no server call: used when the session has already ended). */
const wipe = async (email: string) => {
  await LocalStore.destroy(`${GHOST_PREFIX}${email}`).catch(() => {})
  const keys = (() => { try { return Object.keys(localStorage) } catch { return [] } })()
  for (const key of keys) {
    if (key.startsWith(`pp.${GHOST_PREFIX}${email}.`) || key.startsWith(`pp.${email}.`)) lsRemove(key)
  }
}

/** Leave god mode: back to the owner's own session, and forget everything the view left on this device. */
export const leaveGhost = async (email: string) => {
  await api.exitGhost()
  await wipe(email)
  lsRemove("pp.me")
  window.location.assign("/?view=users")
}

/** Always on top while god mode is on: whose account this is, that it's read-only, and the way out. */
export const GhostBanner = ({ email, by, expiresAt }: { email: string; by: string; expiresAt: string }) => {
  const [leaving, setLeaving] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    document.documentElement.classList.add("is-ghost")
    // The view ends by itself: when it does, nothing of the account stays on this device.
    const timer = window.setTimeout(() => void wipe(email).then(() => window.location.assign("/")), Math.max(0, Date.parse(expiresAt) - Date.now()))
    return () => {
      document.documentElement.classList.remove("is-ghost")
      window.clearTimeout(timer)
    }
  }, [email, expiresAt])
  return (
    <div className="ghost-banner" role="status">
      <span className="ghost-text">Viewing <strong>{email}</strong> · read only · logged ({by})</span>
      <button type="button" disabled={leaving} onClick={() => {
        setLeaving(true)
        setFailed(false)
        leaveGhost(email).catch(() => { setLeaving(false); setFailed(true) })
      }}>{leaving ? "Leaving…" : failed ? "Retry exit" : "Exit"}</button>
    </div>
  )
}
