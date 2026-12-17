import { useRef } from "react"
import type { EngineStatus } from "./local/engine.ts"

/**
 * Warns when drafts aren't safely stored on the server: in test mode (no database, the
 * server keeps drafts in memory) or when the server can't be reached.
 *
 * The row opens and closes by animating its height (a grid row from 0fr to 1fr), so what's below
 * glides rather than jumps, and it keeps its last words while it closes.
 */
export const StatusBanner = ({ status }: { status: Pick<EngineStatus, "connection" | "storage"> & Partial<Pick<EngineStatus, "refused" | "refusedReason" | "slowDown" | "storageFull">> }) => {
  const now = status.storageFull ? "full" : status.connection === "offline" ? (status.slowDown ? "slowDown" : "offline") : (status.refused ?? 0) > 0 ? "refused" : status.storage === "memory" ? "memory" : null
  const last = useRef(now)
  if (now) last.current = now
  const shown = now ?? last.current
  return (
    <div className={`banner-wrap${now ? " is-open" : ""}`} {...(now ? {} : { inert: true })}>
      <div className="banner-clip">
        {shown === "full" ? (
          <div className="banner is-offline" {...(now ? { role: "alert" } : {})}>This device is out of storage. Free up some space so your changes can be kept.</div>
        ) : shown === "refused" ? (
          <div className="banner is-offline" {...(now ? { role: "status" } : {})}>
            {status.refused === 1 ? "One post" : `${status.refused} posts`} can't be saved to the server.
            {status.refusedReason ? ` ${status.refusedReason}` : " It stays on this device; everything else syncs."}
          </div>
        ) : shown === "slowDown" ? (
          <div className="banner is-offline" {...(now ? { role: "status" } : {})}>The server asked us to slow down. Changes stay on this device and will sync shortly.</div>
        ) : shown === "offline" ? (
          <div className="banner is-offline" {...(now ? { role: "status" } : {})}>Can't reach the server. Changes stay on this device.</div>
        ) : shown === "memory" ? (
          <div className="banner is-memory" {...(now ? { role: "alert" } : {})}><strong>Test mode.</strong> Server drafts reset on restart.</div>
        ) : null}
      </div>
    </div>
  )
}
