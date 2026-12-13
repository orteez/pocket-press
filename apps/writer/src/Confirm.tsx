import { useCallback, useRef, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { Sheet } from "./Sheet.tsx"

export interface ConfirmOptions {
  readonly title: string
  readonly message?: string
  /** Label of the button that goes ahead. */
  readonly action: string
}

/**
 * The app's own replacement for `window.confirm`, which looks out of place, blocks the page,
 * and is silently skipped by some in-app browsers.
 *
 * `const [ask, confirmSheet] = useConfirm()`: render `confirmSheet` once, and
 * `if (!(await ask({ ... }))) return` before doing the destructive thing.
 */
export const useConfirm = (): [(options: ConfirmOptions) => Promise<boolean>, ReactNode] => {
  const [options, setOptions] = useState<ConfirmOptions | null>(null)
  const settle = useRef<((ok: boolean) => void) | null>(null)

  const ask = useCallback((next: ConfirmOptions) => {
    settle.current?.(false) // a second question replaces the first
    return new Promise<boolean>((resolve) => {
      settle.current = resolve
      setOptions(next)
    })
  }, [])

  const answer = useCallback((ok: boolean) => {
    settle.current?.(ok)
    settle.current = null
    setOptions(null)
  }, [])

  const cancel = useCallback(() => answer(false), [answer])
  // Keep the text while the sheet slides out.
  const last = useRef<ConfirmOptions | null>(null)
  if (options) last.current = options
  const shown = options ?? last.current

  const node = createPortal(
    <Sheet open={options !== null} onClose={cancel} title={shown?.title ?? "Confirm"}>
      {shown?.message && <p className="sheet-note">{shown.message}</p>}
      <div className="confirm-actions">
        <button type="button" className="primary-btn danger-btn" onClick={() => answer(true)}>{shown?.action}</button>
        <button type="button" className="link-btn" onClick={cancel}>Cancel</button>
      </div>
    </Sheet>,
    document.body
  )
  return [ask, node]
}
