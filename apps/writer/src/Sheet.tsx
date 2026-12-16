import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'

export const Sheet = ({ open, onClose, title, children }: {
  open: boolean
  onClose: () => void
  title: string
  children: ReactNode
}) => {
  const panel = useRef<HTMLDivElement>(null)
  // Callers pass a new onClose every render; the effect below must only run when `open` changes.
  const close = useRef(onClose)
  close.current = onClose

  // The panel slides away over a quarter second. Its content is dropped on close, so without a
  // frozen picture of it the sheet would empty and shrink as it leaves. This is that picture.
  const body = useRef<HTMLDivElement>(null)
  const picture = useRef("")
  const [leaving, setLeaving] = useState(false)
  useLayoutEffect(() => {
    if (open && body.current) picture.current = body.current.innerHTML
  })
  useEffect(() => {
    if (open) return
    if (!picture.current) return
    setLeaving(true)
    const t = window.setTimeout(() => {
      picture.current = ""
      setLeaving(false)
    }, 300)
    return () => window.clearTimeout(t)
  }, [open])

  useEffect(() => {
    if (!open) return
    // Focus moves into the sheet (so a keyboard or screen reader isn't left typing into the
    // page behind it), Tab stays inside, and focus goes back where it was on close.
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null
    // After the tap that opened it has finished: ProseMirror takes focus back at the end of a click.
    const focusTimer = window.setTimeout(() => panel.current?.focus({ preventScroll: true }), 30)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") return close.current()
      if (e.key !== "Tab" || !panel.current) return
      const items = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)]
      if (items.length === 0) return e.preventDefault()
      const first = items[0]!
      const last = items[items.length - 1]!
      const active = document.activeElement
      if (e.shiftKey && (active === first || active === panel.current)) { e.preventDefault(); last.focus() }
      else if (!e.shiftKey && (active === last || !panel.current.contains(active))) { e.preventDefault(); first.focus() }
    }
    window.addEventListener("keydown", onKey)
    return () => {
      window.clearTimeout(focusTimer)
      window.removeEventListener("keydown", onKey)
      if (before?.isConnected) before.focus({ preventScroll: true })
    }
  }, [open])

  return (
    <div className={`sheet-root${open ? " is-open" : ""}`} aria-hidden={!open}>
      <div className="sheet-backdrop" onClick={onClose} />
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={panel}>
        <div className="sheet-grip" />
        <div className="sheet-title">{title}</div>
        <div ref={body} style={{ display: "contents" }}>{open && children}</div>
        {!open && leaving && <div style={{ display: "contents" }} inert dangerouslySetInnerHTML={{ __html: picture.current }} />}
      </div>
    </div>
  )
}
