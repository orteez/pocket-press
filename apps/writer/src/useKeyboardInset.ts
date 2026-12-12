import { useEffect, useState } from "react"

/**
 * Height of whatever covers the bottom of the layout viewport (the on-screen keyboard on iOS),
 * so the toolbar can dock right above it. Android Chrome with `interactive-widget=resizes-content`
 * resizes the layout instead, and this stays 0.
 */
export const useKeyboardInset = (): number => {
  const [inset, setInset] = useState(0)
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const update = () => setInset(Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)))
    update()
    vv.addEventListener("resize", update)
    vv.addEventListener("scroll", update)
    return () => {
      vv.removeEventListener("resize", update)
      vv.removeEventListener("scroll", update)
    }
  }, [])
  return inset
}
