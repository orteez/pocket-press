import { createContext, useContext, useEffect, useState, type ReactNode } from "react"
import { refreshAdmin } from "./adminCache.ts"
import { api } from "./api.ts"
import type { Images } from "./images/index.ts"
import { SyncEngine, type EngineStatus } from "./local/engine.ts"
import { migrateFromLocalStorage } from "./local/migrate.ts"
import { jitter } from "./local/resilience.ts"
import { lsGet, lsRemove, lsSet } from "./safeStorage.ts"
import { LoadingShell } from "./LoadingShell.tsx"
import { LocalStore } from "./local/store.ts"
import { seedBlocks, seedTitle } from "./seed.ts"

export interface Account {
  readonly email: string
  /** God mode: this is someone else's account, shown read-only from the server. */
  readonly ghost: boolean
  readonly store: LocalStore
  readonly engine: SyncEngine
  /** Pictures on this device and their upload queue. Loaded when first needed. */
  readonly images: () => Promise<Images>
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

/** How often to check the server while the app is in front (each phone varies it by up to a fifth). */
const POLL_MS = 15_000
/** Another tab of this account synced this recently: no need to ask the server again. */
const SHARED_FRESH_MS = 8_000
/** Phones woken by the same event (coming online, a deploy) spread their first request over this long. */
const WAKE_SPREAD_MS = 2_000

/**
 * Sync whenever it's likely to matter: now, when the connection comes back, when the app comes
 * back to the front, and every 15 seconds while it's in front. Many tabs of one account share one
 * timeline (a stamp in localStorage), so a hundred tabs ask the server no more than one does.
 */
const autoSync = (engine: SyncEngine, email: string): (() => void) => {
  const visible = () => document.visibilityState === "visible"
  const stampKey = `pp.${email}.syncedAt`
  const freshElsewhere = () => Date.now() - Number(lsGet(stampKey) ?? 0) < SHARED_FRESH_MS
  const timers = new Set<number>()
  const later = (ms: number, f: () => void) => {
    const t = window.setTimeout(() => { timers.delete(t); f() }, ms)
    timers.add(t)
  }
  const onOnline = () => later(jitter(WAKE_SPREAD_MS), () => void engine.syncNow())
  const onVisibility = () => {
    if (visible() && !freshElsewhere()) later(jitter(WAKE_SPREAD_MS / 2), () => engine.kick())
  }
  window.addEventListener("online", onOnline)
  document.addEventListener("visibilitychange", onVisibility)
  let stopped = false
  let timer = 0
  const poll = () => {
    if (stopped) return
    if (visible() && !freshElsewhere()) engine.kick()
    timer = window.setTimeout(poll, POLL_MS * (0.8 + Math.random() * 0.4))
  }
  timer = window.setTimeout(poll, POLL_MS * (0.8 + Math.random() * 0.4))
  const unsubscribe = engine.subscribe((s) => {
    if (!s.syncing && s.connection === "online") lsSet(stampKey, String(Date.now()))
  })
  engine.kick()
  return () => {
    stopped = true
    window.removeEventListener("online", onOnline)
    document.removeEventListener("visibilitychange", onVisibility)
    window.clearTimeout(timer)
    for (const t of timers) window.clearTimeout(t)
    unsubscribe()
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
        const storageKey = ghost ? `${GHOST_PREFIX}${email}` : email
        const store = await LocalStore.open(storageKey)
        if (!ghost) await migrateFromLocalStorage(store)
        if (cancelled) return store.close()
        const engine = new SyncEngine(store, api, ghost ? { readOnly: true } : { seed: { title: seedTitle, blocks: seedBlocks } })
        const stop = autoSync(engine, storageKey)
        let pictures: Promise<Images> | undefined
        // A failed load (offline before the app was cached) is tried again next time.
        const images = () => (pictures ??= import("./images/index.ts").then((m) => m.openImages(storageKey, api)).catch((e) => { pictures = undefined; throw e }))
        const forget = engine.subscribe((s) => {
          if (s.connection !== "online") return
          if (s.images) lsSet(`pp.${storageKey}.imageBase`, s.images)
          else lsRemove(`pp.${storageKey}.imageBase`)
        })
        // Uploads left over from last time (the app was closed or killed) carry on.
        if (!ghost && lsGet(`pp.${storageKey}.images`)) void images().catch(() => {})
        cleanup = () => {
          forget()
          void pictures?.then((p) => p.dispose()).catch(() => {})
          stop()
          engine.dispose()
          store.close()
        }
        if (!ghost) void refreshAdmin(email)
        setAccount({ email, ghost, store, engine, images })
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
