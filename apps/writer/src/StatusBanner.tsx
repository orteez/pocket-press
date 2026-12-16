import { useRef } from "react"
import type { EngineStatus } from "./local/engine.ts"

/**
 * Warns when drafts aren't safely stored on the server: in test mode (no database, the
 * server keeps drafts in memory) or when the server can't be reached.
 *
 * The row opens and closes by animating its height (a grid row from 0fr to 1fr), so what's below
 * glides rather than jumps, and it keeps its last words while it closes.
 */
export const StatusBanner = ({ status }: { status: Pick<EngineStatus, "connection" | "storage"> }) => {
  const now = status.connection === "offline" ? "offline" : status.storage === "memory" ? "memory" : null
  const last = useRef(now)
  if (now) last.current = now
  const shown = now ?? last.current
  return (
    <div className={`banner-wrap${now ? " is-open" : ""}`} {...(now ? {} : { inert: true })}>
      <div className="banner-clip">
        {shown === "offline" ? (
          <div className="banner is-offline" {...(now ? { role: "status" } : {})}>Can't reach the server. Changes stay on this device.</div>
        ) : shown === "memory" ? (
          <div className="banner is-memory" {...(now ? { role: "alert" } : {})}><strong>Test mode.</strong> Server drafts reset on restart.</div>
        ) : null}
      </div>
    </div>
  )
}
