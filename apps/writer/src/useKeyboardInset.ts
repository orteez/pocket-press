import { useEffect, useState } from "react"

export interface Viewport {
  /** Where the visible area ends, in layout-viewport pixels from the top: just above the keyboard. */
  readonly bottom: number | null
  /** True while the on-screen keyboard is up (so the toolbar needn't clear the home indicator). */
  readonly keyboard: boolean
}

/**
 * Where the toolbar should sit. On iOS the keyboard covers the page without resizing it, and
 * `window.innerHeight` also counts Safari's own bottom bar, so subtracting from it floats the
 * toolbar too high. The visual viewport knows exactly what is visible: its bottom edge is
 * `offsetTop + height` in the same coordinates `position: fixed` uses. `null` means no
 * visual viewport (the toolbar then rests at the bottom of the screen).
 * Android Chrome with `interactive-widget=resizes-content` resizes the layout itself.
 */
export const useVisibleBottom = (): Viewport => {
  const [state, setState] = useState<Viewport>({ bottom: null, keyboard: false })
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    let frame = 0
    const update = () => {
      frame = 0
      const bottom = Math.round(vv.offsetTop + vv.height)
      // A keyboard is far taller than any browser bar growing or shrinking.
      const keyboard = window.screen.height > 0 && vv.height < Math.min(window.innerHeight, window.screen.height) * 0.75
      setState((s) => (s.bottom === bottom && s.keyboard === keyboard ? s : { bottom, keyboard }))
    }
    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(update)
    }
    update()
    vv.addEventListener("resize", schedule)
    vv.addEventListener("scroll", schedule)
    return () => {
      vv.removeEventListener("resize", schedule)
      vv.removeEventListener("scroll", schedule)
      if (frame !== 0) cancelAnimationFrame(frame)
    }
  }, [])
  return state
}
