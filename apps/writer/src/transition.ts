import { flushSync } from "react-dom"
import type { Route } from "./route.ts"
import { keyboardHeld } from "./titleFocus.ts"

/**
 * Screen transitions: motion shows where you are. Going deeper (list -> post, account -> settings)
 * pushes the new screen in from the right while the old one shifts left and dims; going back
 * reverses it; moving between siblings cross-fades. Same-document View Transitions, so it is only
 * an enhancement: without the API, under reduced motion, or while the keyboard is moving the
 * editor's frame, the screen simply changes at once.
 */
export type Direction = "forward" | "back" | "fade"

/** How deep a screen sits: the list is the root. */
const DEPTH: Record<Route["kind"], number> = { list: 0, post: 1, assistants: 1, blog: 1, account: 1, inbox: 1, settings: 2, invites: 2, reports: 2, users: 2, capture: 2, readers: 2 }

export const directionOf = (from: Route, to: Route): Direction => {
  const d = DEPTH[to.kind] - DEPTH[from.kind]
  return d > 0 ? "forward" : d < 0 ? "back" : "fade"
}

/** Screens that load on demand register here, so a transition never starts before its destination can render. */
const loaders: Partial<Record<Route["kind"], () => Promise<unknown>>> = {}
export const registerScreen = (kind: Route["kind"], load: () => Promise<unknown>) => void (loaders[kind] = load)

const sameScreen = (a: Route, b: Route) => a.kind === b.kind && (a.kind !== "post" || (b.kind === "post" && a.postId === b.postId))

// The editor frame follows the visual viewport (keyboard, browser bars): never animate over a resize.
let lastResize = -Infinity
if (typeof window !== "undefined") window.visualViewport?.addEventListener("resize", () => (lastResize = performance.now()))
const viewportBusy = () => {
  const vv = window.visualViewport
  return performance.now() - lastResize < 120 || (vv !== null && vv.height < window.innerHeight - 80)
}

const canAnimate = () =>
  typeof document.startViewTransition === "function" &&
  document.visibilityState === "visible" &&
  !matchMedia("(prefers-reduced-motion: reduce)").matches &&
  !viewportBusy() &&
  !keyboardHeld() // a new post: the keyboard is on its way up

let active: ViewTransition | null = null
let seq = 0

/**
 * Change screens: `apply` must set the new route (it is called once the destination is ready,
 * inside the transition, and must read the latest target itself so a superseded call is harmless).
 */
export const transition = async (from: Route, to: Route, apply: () => void): Promise<void> => {
  const mine = ++seq
  const running = active
  if (sameScreen(from, to) || running || !canAnimate()) {
    // Rapid taps: end whatever is mid-flight and land on the latest screen straight away.
    running?.skipTransition()
    apply()
    return
  }
  const load = loaders[to.kind]
  if (load) {
    try {
      await load()
    } catch {
      // The screen failed to load: change at once, so the error shows where it should.
    }
    if (mine !== seq) return // a newer navigation applies the latest target itself
    if (active || !canAnimate()) {
      apply()
      return
    }
  }
  const root = document.documentElement
  root.dataset.nav = directionOf(from, to)
  let applied = false
  const run = () => {
    if (applied) return
    applied = true
    flushSync(apply)
  }
  let t: ViewTransition
  try {
    t = document.startViewTransition(run)
  } catch {
    delete root.dataset.nav
    run()
    return
  }
  active = t
  // A skipped transition rejects these; that is expected, not an error.
  t.ready.catch(() => {})
  t.updateCallbackDone.catch(() => {})
  const done = () => {
    if (active === t) {
      active = null
      delete root.dataset.nav
    }
    run() // a skipped or failed transition still ends on the right screen
  }
  void t.finished.then(done, done)
}
