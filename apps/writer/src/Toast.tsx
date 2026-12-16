import { useEffect, useRef, useSyncExternalStore } from "react"

/**
 * One undo toast at a time, for actions that happen at once and can be taken back for a few seconds.
 * `undoable` does nothing but show the toast: the caller has already hidden the item. A destructive
 * `commit` runs exactly once: when the toast expires, when another toast replaces it, or when
 * `flushUndos` is called (the page hides, the route changes, signing out). `undo` cancels it.
 */
interface Entry {
  readonly id: number
  readonly message: string
  readonly undo: () => void | Promise<void>
  readonly commit?: () => void | Promise<void>
  readonly key?: string
  settled: boolean
}

const SHOW_MS = 6000
let current: Entry | null = null
let nextId = 1
let timer: number | undefined
let remaining = SHOW_MS
let startedAt = 0
const live = new Set<string>()
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())

const clear = () => {
  window.clearTimeout(timer)
  timer = undefined
}
const arm = (ms: number) => {
  clear()
  remaining = ms
  startedAt = Date.now()
  timer = window.setTimeout(() => settle(current, false), ms)
}

/** Take an entry off the screen; commit it unless it was undone. Safe to call twice. */
const settle = (entry: Entry | null, undone: boolean): Promise<void> => {
  if (!entry || entry.settled) return Promise.resolve()
  entry.settled = true
  if (entry.key) live.delete(entry.key)
  if (current === entry) {
    current = null
    clear()
    emit()
  }
  const run = undone ? entry.undo : entry.commit
  return run ? Promise.resolve(run()).catch(() => {}) : Promise.resolve()
}

export const undoable = (options: { message: string; undo: () => void | Promise<void>; commit?: () => void | Promise<void>; key?: string }) => {
  if (options.key && live.has(options.key)) return // a double tap acts once
  if (options.key) live.add(options.key)
  void settle(current, false) // a second toast commits the first cleanly
  current = { id: nextId++, settled: false, ...options }
  arm(SHOW_MS)
  emit()
}

/** Commit everything pending now (the toast goes with it). */
export const flushUndos = (): Promise<void> => (current?.commit ? settle(current, false) : Promise.resolve())

const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))
const snapshot = () => current

/** Render once, at the app root. */
export const ToastHost = ({ routeKey }: { routeKey: string }) => {
  const entry = useSyncExternalStore(subscribe, snapshot)
  const el = useRef<HTMLDivElement>(null)

  // Leaving a screen, or hiding the app, must not lose a pending commit.
  useEffect(() => () => void flushUndos(), [routeKey])
  useEffect(() => {
    const hide = () => document.visibilityState === "hidden" && void flushUndos()
    const gone = () => void flushUndos()
    document.addEventListener("visibilitychange", hide)
    window.addEventListener("pagehide", gone)
    return () => {
      document.removeEventListener("visibilitychange", hide)
      window.removeEventListener("pagehide", gone)
    }
  }, [])

  // Stay above the keyboard and any bar docked at the bottom.
  useEffect(() => {
    const node = el.current
    if (!node) return
    const vv = window.visualViewport
    const place = () => {
      const kb = vv ? Math.max(0, window.innerHeight - vv.offsetTop - vv.height) : 0
      const bar = document.querySelector<HTMLElement>(".selection-bar, .toolbar")
      const lift = kb + (bar?.offsetHeight ?? 0)
      node.style.setProperty("--lift", `${Math.round(lift)}px`)
    }
    place()
    vv?.addEventListener("resize", place)
    return () => vv?.removeEventListener("resize", place)
  }, [entry?.id])

  if (!entry) return null
  const hold = () => {
    if (timer === undefined) return
    remaining = Math.max(1500, remaining - (Date.now() - startedAt))
    clear()
  }
  const release = () => timer === undefined && current === entry && arm(remaining)
  return (
    <div ref={el} key={entry.id} className="undo-bar" role="status" aria-live="polite"
      onPointerDown={hold} onPointerUp={release} onPointerCancel={release} onPointerLeave={release}>
      <span className="undo-text">{entry.message}</span>
      <button type="button" onClick={() => settle(entry, true)}>Undo</button>
    </div>
  )
}
