import { useEffect, useLayoutEffect, useState, type RefObject } from "react"

/**
 * Keeps the editor's frame exactly over what's visible, so the page itself never scrolls.
 *
 * On iOS the keyboard covers the page without resizing it. If the page scrolls, iOS pans the
 * visual viewport on its own scrolling thread and tells JavaScript afterwards, so anything
 * positioned from script (a toolbar chasing the keyboard) trails a frame or more behind:
 * jitter, however fast the script is. So the editor is a fixed frame the size of the visual
 * viewport, its content scrolls inside it (on that same smooth thread), and the toolbar is an
 * ordinary row at the frame's bottom: nothing moves from script while scrolling.
 *
 * The frame changes only when the visual viewport does: the keyboard opening or closing, a
 * browser bar growing, or iOS shifting the page to show the caret on focus. Without a visual
 * viewport the frame is the full screen (its CSS default). Android Chrome with
 * `interactive-widget=resizes-content` resizes the layout itself, and this follows along.
 *
 * Returns whether the on-screen keyboard is up (so the toolbar needn't clear the home indicator).
 */
export const useViewportFrame = (frame: RefObject<HTMLElement | null>): boolean => {
  const [keyboard, setKeyboard] = useState(false)
  // Nothing behind the frame may scroll: a touch that runs off the end of the content would
  // otherwise scroll the page and pan the frame out from under the finger.
  useLayoutEffect(() => {
    document.documentElement.classList.add("is-framed")
    return () => document.documentElement.classList.remove("is-framed")
  }, [])
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    let pending = 0
    let last = ""
    const update = () => {
      pending = 0
      const el = frame.current
      const top = Math.round(vv.offsetTop)
      const height = Math.round(vv.height)
      const key = `${top}/${height}`
      // Layout only when something changed; scroll events with nothing new cost nothing.
      if (el && key !== last) {
        last = key
        el.style.top = `${top}px`
        el.style.height = `${height}px`
      }
      // A keyboard is far taller than any browser bar growing or shrinking.
      const up = window.screen.height > 0 && vv.height < Math.min(window.innerHeight, window.screen.height) * 0.75
      setKeyboard((k) => (k === up ? k : up))
    }
    const schedule = () => {
      if (pending === 0) pending = requestAnimationFrame(update)
    }
    update()
    vv.addEventListener("resize", schedule)
    vv.addEventListener("scroll", schedule)
    return () => {
      vv.removeEventListener("resize", schedule)
      vv.removeEventListener("scroll", schedule)
      if (pending !== 0) cancelAnimationFrame(pending)
    }
  }, [frame])
  return keyboard
}
