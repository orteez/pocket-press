/**
 * Haptic feedback with a tiny vocabulary: tick (a selection changed), tap (a small action took
 * effect), success (something finished), warn (something was refused).
 *
 * Android/Chrome: `navigator.vibrate` with short patterns. iOS Safari has no Vibration API, but
 * toggling an `<input type="checkbox" switch>` plays the system switch haptic (Safari 17.4+), and
 * only when the toggle happens synchronously inside a user-gesture handler. So the first pulse of
 * every pattern is fired synchronously; later pulses are timed and may be dropped by iOS.
 * Everywhere else, and under reduced motion or when switched off, these are silent no-ops.
 */
const KEY = "pp.haptics"
const GAP = 70
const MIN_INTERVAL = 25

type Pattern = { vibrate: number | Array<number>; pulses: number }
const patterns = {
  tick: { vibrate: 6, pulses: 1 },
  tap: { vibrate: 12, pulses: 1 },
  success: { vibrate: [10, 50, 16], pulses: 2 },
  warn: { vibrate: [14, 40, 14, 40, 14], pulses: 3 }
} satisfies Record<string, Pattern>

let input: HTMLInputElement | null = null
let label: HTMLLabelElement | null = null
let last = 0

const safe = <T>(f: () => T): T | undefined => {
  try { return f() } catch { return undefined }
}

/** The writer's choice; on unless explicitly turned off. */
export const hapticsEnabled = (): boolean => safe(() => localStorage.getItem(KEY) !== "0") ?? true
export const setHapticsEnabled = (on: boolean): void => {
  safe(() => localStorage.setItem(KEY, on ? "1" : "0"))
}

const isIos = (): boolean =>
  typeof navigator !== "undefined" &&
  (/iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1))

const reduced = (): boolean => safe(() => matchMedia("(prefers-reduced-motion: reduce)").matches) ?? false

/** Created on first use: invisible, out of layout, never focusable, hidden from assistive tech. */
const mount = (): boolean => {
  if (input?.isConnected) return true
  if (typeof document === "undefined" || !document.body) return false
  label = document.createElement("label")
  label.setAttribute("aria-hidden", "true")
  label.setAttribute("data-haptic", "")
  label.style.cssText =
    "position:fixed;left:0;top:0;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none;contain:strict;-webkit-user-select:none;user-select:none"
  input = document.createElement("input")
  input.type = "checkbox"
  input.setAttribute("switch", "")
  input.tabIndex = -1
  input.setAttribute("aria-hidden", "true")
  label.appendChild(input)
  document.body.appendChild(label)
  return true
}

const pulse = (): void => {
  if (!mount() || !label) return
  const before = document.activeElement
  label.click()
  // A click on a label must not move focus; if some engine does, put it back (keeps the keyboard up).
  if (document.activeElement !== before && before instanceof HTMLElement) before.focus({ preventScroll: true })
}

const play = (p: Pattern): void => {
  safe(() => {
    if (!hapticsEnabled() || reduced()) return
    const now = Date.now()
    if (now - last < MIN_INTERVAL) return
    last = now
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      navigator.vibrate(p.vibrate)
    } else if (isIos()) {
      pulse() // inside the caller's gesture
      for (let i = 1; i < p.pulses; i++) setTimeout(() => safe(pulse), i * GAP)
    }
  })
}

export const tick = (): void => play(patterns.tick)
export const tap = (): void => play(patterns.tap)
export const success = (): void => play(patterns.success)
export const warn = (): void => play(patterns.warn)
