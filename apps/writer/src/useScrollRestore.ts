import { useCallback, useLayoutEffect, useRef, useState } from "react"

/**
 * Coming back to a list should look exactly as it was left: same scroll position, same filter,
 * and rows drawn at once from what was last on screen instead of an empty list that fills in.
 * Everything here lives in memory for the session (a reload starts fresh, which is what people expect).
 */
const scrolls = new Map<string, number>()
const memory = new Map<string, unknown>()

/**
 * Remember the page's scroll position under `key`, and put it back the first time `ready` is true
 * (when the rows it scrolled over exist). Scroll is recorded as it happens: by the time a screen
 * unmounts, navigation has already scrolled the window to the top.
 */
export const useScrollRestore = (key: string, ready: boolean) => {
  const restored = useRef(false)
  useLayoutEffect(() => {
    if (!ready || restored.current) return
    restored.current = true
    const y = scrolls.get(key) ?? 0
    if (y > 0) window.scrollTo(0, y)
  }, [key, ready])
  useLayoutEffect(() => {
    // Until the position is back, the window sits at the top: don't record that over the saved one.
    const onScroll = () => {
      if (restored.current) scrolls.set(key, window.scrollY)
    }
    window.addEventListener("scroll", onScroll, { passive: true })
    return () => window.removeEventListener("scroll", onScroll)
  }, [key])
}

/** `useState` that survives leaving the screen and coming back (for a filter or a view). */
export const useRemembered = <T,>(key: string, initial: T): [T, (next: T) => void] => {
  const [value, set] = useState<T>(() => (memory.has(key) ? (memory.get(key) as T) : initial))
  const update = useCallback((next: T) => {
    memory.set(key, next)
    set(next)
  }, [key])
  return [value, update]
}

/**
 * The last rows a screen showed, per store, to start from on the next visit. `read` returns them
 * (or null the first time), `write` records the latest.
 */
export const lastRows = <T,>(owner: object, key: string): [read: () => T | null, write: (rows: T) => void] => {
  const k = `${key}:${ids.get(owner) ?? ids.set(owner, ++next).get(owner)}`
  return [() => (memory.get(k) as T | undefined) ?? null, (rows) => void memory.set(k, rows)]
}
const ids = new WeakMap<object, number>()
let next = 0
