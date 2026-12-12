import type { EngineStatus } from "./local/engine.ts"

/**
 * Warns when drafts aren't safely stored on the server: in test mode (no database, the
 * server keeps drafts in memory) or when the server can't be reached.
 */
export const StatusBanner = ({ status }: { status: Pick<EngineStatus, "connection" | "storage"> }) => {
  if (status.connection === "offline") {
    return (
      <div className="banner is-offline" role="status">
        Can't reach the server. Changes are saved on this device and will sync when it's back.
      </div>
    )
  }
  if (status.storage === "memory") {
    return (
      <div className="banner is-memory" role="alert">
        <strong>Test mode, no database.</strong> Drafts on the server are wiped whenever it restarts.
        This device keeps its own copy, but don't rely on it for anything you want to keep.
      </div>
    )
  }
  return null
}
