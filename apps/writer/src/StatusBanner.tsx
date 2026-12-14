import type { EngineStatus } from "./local/engine.ts"

/**
 * Warns when drafts aren't safely stored on the server: in test mode (no database, the
 * server keeps drafts in memory) or when the server can't be reached.
 */
export const StatusBanner = ({ status }: { status: Pick<EngineStatus, "connection" | "storage"> }) => {
  if (status.connection === "offline") {
    return (
      <div className="banner is-offline" role="status">
        Can't reach the server. Changes stay on this device.
      </div>
    )
  }
  if (status.storage === "memory") {
    return (
      <div className="banner is-memory" role="alert">
        <strong>Test mode.</strong> Server drafts reset on restart.
      </div>
    )
  }
  return null
}
