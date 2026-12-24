/**
 * Horizontal swipe on a block, tuned not to fight text selection or vertical scrolling.
 *
 * Rules (the part of the spike to tune on a real phone):
 *  - Touch/pen only. A mouse drag in a contenteditable is text selection, so desktop uses
 *    the arrow buttons and Mod+Alt+Left/Right instead. A swipe may start on a button.
 *  - The block has `touch-action: pan-y`: the browser keeps vertical scrolling, and we get
 *    horizontal movement without a pointercancel.
 *  - A gesture locks into "swipe" only if it goes clearly sideways (|dx| > LOCK_PX and
 *    |dx| > RATIO * |dy|) before a long-press would start native selection (LONG_PRESS_MS),
 *    and only when no text is selected. Anything that goes vertical first is scroll.
 *  - Commit past COMMIT_FRACTION of the width, or on a fast flick.
 */
export const LOCK_PX = 10
export const RATIO = 1.4
export const LONG_PRESS_MS = 450
export const COMMIT_FRACTION = 0.22
export const FLICK_PX_PER_MS = 0.45
/** Space between the outgoing card and the incoming one, on top of a full block width. */
export const PEEK_GAP = 8

export type GesturePhase = "idle" | "pending" | "swiping" | "rejected"

/** Decide what a pending gesture becomes. Pure, so it can be unit tested. */
export const classify = (dx: number, dy: number, elapsedMs: number): GesturePhase => {
  const ax = Math.abs(dx)
  const ay = Math.abs(dy)
  if (elapsedMs > LONG_PRESS_MS && ax < LOCK_PX) return "rejected" // long-press: native selection
  if (ay > LOCK_PX && ay >= ax) return "rejected" // vertical first: scroll
  if (ax > LOCK_PX && ax > RATIO * ay) return "swiping"
  return "pending"
}

/** Should a released swipe change the variant? Returns the step, or 0 to snap back. */
export const commitStep = (dx: number, width: number, velocity: number): -1 | 0 | 1 => {
  const far = Math.abs(dx) > width * COMMIT_FRACTION
  const flick = Math.abs(velocity) > FLICK_PX_PER_MS && Math.abs(dx) > LOCK_PX * 2
  if (!far && !flick) return 0
  // Swipe left (negative dx) reveals the next card, like flipping forward.
  return dx < 0 ? 1 : -1
}

export interface SwipeOptions {
  /** Number of variants; blocks with 1 variant ignore swipes completely (no accidental wobble while scrolling). */
  count: () => number
  /** Apply the change. Called at release, so the new text is on screen straight away. */
  onCommit: (step: 1 | -1) => void
  /** Whether a text selection inside this block should block swiping. */
  hasSelection: () => boolean
  /** Optional element that peeks the adjacent variant alongside the card being dragged. */
  peek?: HTMLElement
  /** Called when the swipe direction changes (or resets to 0), so the host can populate `peek`. */
  onPreview?: (step: -1 | 0 | 1) => void
}

export const attachSwipe = (root: HTMLElement, track: HTMLElement, opts: SwipeOptions): (() => void) => {
  let phase: GesturePhase = "idle"
  let pointerId = -1
  let x0 = 0, y0 = 0, t0 = 0
  let lastX = 0, lastT = 0, velocity = 0
  let suppressClickUntil = 0
  let previewDir: -1 | 0 | 1 = 0
  let clearPeekTimer = 0

  const setX = (x: number, animate: boolean, opacity = 1, ms = 150) => {
    track.style.transition = animate ? `transform ${ms}ms cubic-bezier(.2,.8,.2,1), opacity ${ms}ms` : "none"
    track.style.transform = x === 0 ? "" : `translate3d(${x}px,0,0)`
    track.style.opacity = opacity === 1 ? "" : String(opacity)
  }

  const setPeek = (x: number, animate: boolean, opacity: number) => {
    const peek = opts.peek
    if (!peek) return
    peek.style.transition = animate ? "transform 150ms cubic-bezier(.2,.8,.2,1), opacity 150ms" : "none"
    peek.style.transform = `translate3d(${x}px,0,0)`
    peek.style.opacity = String(opacity)
  }

  const clearPeek = () => {
    window.clearTimeout(clearPeekTimer)
    clearPeekTimer = 0
    if (previewDir !== 0) {
      previewDir = 0
      opts.onPreview?.(0)
    }
    const peek = opts.peek
    if (peek) {
      peek.style.transition = "none"
      peek.style.transform = ""
      peek.style.opacity = ""
    }
  }

  const reset = () => {
    phase = "idle"
    pointerId = -1
    root.classList.remove("pp-swiping")
  }

  const onDown = (e: PointerEvent) => {
    if (e.pointerType === "mouse" || phase !== "idle") return
    if (opts.count() <= 1) return
    clearPeek()
    phase = "pending"
    pointerId = e.pointerId
    x0 = lastX = e.clientX
    y0 = e.clientY
    t0 = lastT = e.timeStamp
    velocity = 0
  }

  const onMove = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return
    const dx = e.clientX - x0
    const dy = e.clientY - y0
    if (phase === "pending") {
      const next = classify(dx, dy, e.timeStamp - t0)
      if (next === "swiping" && (opts.hasSelection() || opts.count() <= 1)) phase = "rejected"
      else phase = next
      if (phase === "rejected") return reset()
      if (phase !== "swiping") return
      root.classList.add("pp-swiping")
      try { root.setPointerCapture(e.pointerId) } catch { /* pointer already gone */ }
    }
    if (phase !== "swiping") return
    e.preventDefault()
    const dt = Math.max(1, e.timeStamp - lastT)
    velocity = (e.clientX - lastX) / dt
    lastX = e.clientX
    lastT = e.timeStamp
    const width = root.clientWidth || 1
    const dir: -1 | 1 = dx < 0 ? 1 : -1
    if (dir !== previewDir) {
      previewDir = dir
      opts.onPreview?.(dir)
    }
    const progress = Math.min(1, Math.abs(dx) / (width * COMMIT_FRACTION))
    setX(dx, false, 1 - Math.min(0.45, Math.abs(dx) / (width * 1.4)))
    // The incoming card travels a whole block width from the current one, so the two never overlap.
    setPeek(dx + dir * (width + PEEK_GAP), false, 0.25 + 0.7 * progress)
  }

  const finish = (e: PointerEvent, cancelled: boolean) => {
    if (e.pointerId !== pointerId) return
    const wasSwiping = phase === "swiping"
    reset()
    if (!wasSwiping) return
    suppressClickUntil = e.timeStamp + 400
    const dx = e.clientX - x0
    const width = root.clientWidth || 1
    const step = cancelled || opts.count() <= 1 ? 0 : commitStep(dx, width, velocity)
    if (step === 0) {
      setX(0, true)
      if (previewDir !== 0) {
        setPeek(previewDir * (width + PEEK_GAP), true, 0)
        clearPeekTimer = window.setTimeout(clearPeek, 160)
      }
      return
    }
    // Commit immediately at release, then glide the new card in from where the peek card sat.
    const startX = dx + step * (width + PEEK_GAP)
    const startOpacity = Number(opts.peek?.style.opacity || 1)
    clearPeek()
    opts.onCommit(step)
    setX(startX, false, startOpacity)
    void track.offsetWidth // reflow so the next transition runs
    setX(0, true, 1, 220)
  }

  const onUp = (e: PointerEvent) => finish(e, false)
  const onCancel = (e: PointerEvent) => finish(e, true)
  const onClick = (e: MouseEvent) => {
    if (e.timeStamp < suppressClickUntil) {
      e.preventDefault()
      e.stopPropagation()
    }
  }

  root.addEventListener("pointerdown", onDown)
  root.addEventListener("pointermove", onMove, { passive: false })
  root.addEventListener("pointerup", onUp)
  root.addEventListener("pointercancel", onCancel)
  root.addEventListener("click", onClick, true)
  return () => {
    window.clearTimeout(clearPeekTimer)
    root.removeEventListener("pointerdown", onDown)
    root.removeEventListener("pointermove", onMove)
    root.removeEventListener("pointerup", onUp)
    root.removeEventListener("pointercancel", onCancel)
    root.removeEventListener("click", onClick, true)
  }
}
