import { useEffect, useState, type RefObject } from "react"

/**
 * Where the toolbar should sit. On iOS the keyboard covers the page without resizing it, and
 * `window.innerHeight` also counts Safari's own bottom bar, so subtracting from it floats the
 * toolbar too high. The visual viewport knows exactly what is visible: its bottom edge is
 * `offsetTop + height` in the same coordinates `position: fixed` uses. Without a visual
 * viewport the toolbar rests at the bottom of the screen (its CSS default).
 * Android Chrome with `interactive-widget=resizes-content` resizes the layout itself.
 *
 * The position is written straight to the element, in the same frame the viewport event
 * fires. Going through React state instead re-rendered the whole editor on every scroll
 * event and landed a frame or more late, which showed as the bar jittering while scrolling.
 *
 * Returns whether the on-screen keyboard is up (so the toolbar needn't clear the home indicator).
 */
export const useToolbarPosition = (toolbar: RefObject<HTMLElement | null>): boolean => {
  const [keyboard, setKeyboard] = useState(false)
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    let frame = 0
    const update = () => {
      frame = 0
      const bottom = Math.round(vv.offsetTop + vv.height)
      const el = toolbar.current
      // Written every time (cheap, and right even if the toolbar was just remounted).
      if (el) el.style.transform = `translateY(calc(${bottom}px - 100%))`
      // A keyboard is far taller than any browser bar growing or shrinking.
      const up = window.screen.height > 0 && vv.height < Math.min(window.innerHeight, window.screen.height) * 0.75
      setKeyboard((k) => (k === up ? k : up))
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
  }, [toolbar])
  return keyboard
}
