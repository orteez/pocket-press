import { createContext, useContext, useEffect, useState, type ReactNode } from "react"
import { refreshAdmin } from "./adminCache.ts"
import { api } from "./api.ts"
import { SyncEngine, type EngineStatus } from "./local/engine.ts"
import { migrateFromLocalStorage } from "./local/migrate.ts"
import { LoadingShell } from "./LoadingShell.tsx"
import { LocalStore } from "./local/store.ts"
import { seedBlocks, seedTitle } from "./seed.ts"

export interface Account {
  readonly email: string
  /** God mode: this is someone else's account, shown read-only from the server. */
  readonly ghost: boolean
  readonly store: LocalStore
  readonly engine: SyncEngine
}

const AccountContext = createContext<Account | null>(null)

export const useAccount = (): Account => {
  const a = useContext(AccountContext)
  if (!a) throw new Error("useAccount outside AccountProvider")
  return a
}

export const useEngineStatus = (): EngineStatus => {
  const { engine } = useAccount()
  const [status, setStatus] = useState(engine.status)
  useEffect(() => engine.subscribe(setStatus), [engine])
  return status
}

/** How often to check the server while the app is in front. */
const POLL_MS = 15_000

/**
 * Sync whenever it's likely to matter: now, when the connection comes back, when the app comes
 * back to the front, and every 15 seconds while it's in front.
 */
const autoSync = (engine: SyncEngine): (() => void) => {
  const visible = () => document.visibilityState === "visible"
  const onOnline = () => engine.kick()
  const onVisibility = () => {
    if (visible()) engine.kick()
  }
  window.addEventListener("online", onOnline)
  document.addEventListener("visibilitychange", onVisibility)
  const timer = window.setInterval(() => {
    if (visible()) void engine.syncNow()
  }, POLL_MS)
  engine.kick()
  return () => {
    window.removeEventListener("online", onOnline)
    document.removeEventListener("visibilitychange", onVisibility)
    window.clearInterval(timer)
  }
}

/** Opens this account's store on the device and keeps it syncing while signed in. */
export const GHOST_PREFIX = "ghost~"

export const AccountProvider = ({ email, ghost = false, children }: { email: string; ghost?: boolean; children: ReactNode }) => {
  const [account, setAccount] = useState<Account | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    let cleanup = () => {}
    void (async () => {
      try {
        // A ghost view keeps its own throwaway copy, never mixed with a real account's, and sends nothing.
        const store = await LocalStore.open(ghost ? `${GHOST_PREFIX}${email}` : email)
        if (!ghost) await migrateFromLocalStorage(store)
        if (cancelled) return store.close()
        const engine = new SyncEngine(store, api, ghost ? { readOnly: true } : { seed: { title: seedTitle, blocks: seedBlocks } })
        const stop = autoSync(engine)
        cleanup = () => {
          stop()
          engine.dispose()
          store.close()
        }
        void refreshAdmin(email)
        setAccount({ email, ghost, store, engine })
      } catch {
        setFailed(true)
      }
    })()
    return () => {
      cancelled = true
      cleanup()
    }
  }, [email, ghost])

  if (failed) {
    return <div className="app"><p className="loading-note">This browser can't store drafts (private mode?). PocketPress needs storage to work offline.</p></div>
  }
  if (!account) return <LoadingShell />
  return <AccountContext.Provider value={account}>{children}</AccountContext.Provider>
}
