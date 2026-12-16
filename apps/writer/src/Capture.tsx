import { newId } from "@pocketpress/editor/ids"
import { MAX_FRAGMENT_LENGTH } from "@pocketpress/schema"
import { useEffect, useRef, useState } from "react"
import { useAccount, useEngineStatus } from "./account.tsx"
import { fragmentUnsynced } from "./local/store.ts"
import { StatusBanner } from "./StatusBanner.tsx"

/** How long after the last keystroke a fragment is written to the device. */
const SAVE_MS = 300

/**
 * Quick capture: one big text box, focused on arrival. The fragment is saved on this device as
 * you type (no save button), so closing the app at any moment keeps it, and it syncs whenever
 * there's a connection. Opened from the home-screen shortcut, the share sheet, or the inbox.
 */
export const Capture = ({ fragmentId: existingId, shared, onDone, onSaved, onNew }: {
  /** Edit this fragment; otherwise start a new one. */
  fragmentId?: string | undefined
  /** Text from the share sheet: saved as a new fragment straight away. */
  shared?: string | undefined
  onDone: () => void
  /** The fragment now exists on the device (first keystroke or a share): the URL can point at it. */
  onSaved: (fragmentId: string) => void
  /** Moved on to a new, still empty fragment. */
  onNew: () => void
}) => {
  const { store, engine } = useAccount()
  const status = useEngineStatus()
  const [fragmentId, setFragmentId] = useState(() => existingId ?? newId("f_"))
  const [text, setText] = useState(shared?.slice(0, MAX_FRAGMENT_LENGTH) ?? "")
  const [loaded, setLoaded] = useState(existingId === undefined)
  const [state, setState] = useState<"empty" | "saving" | "device" | "synced">("empty")
  const box = useRef<HTMLTextAreaElement>(null)
  const timer = useRef<number | undefined>(undefined)
  const pending = useRef<{ id: string; text: string } | null>(null)
  const saved = useRef(new Set<string>())
  /** The fragment on screen; a save finishing in the background for an earlier one leaves the UI alone. */
  const currentId = useRef(fragmentId)
  currentId.current = fragmentId

  const refreshState = async (id: string) => {
    const f = await store.getFragment(id)
    if (id === currentId.current) setState(!f ? "empty" : fragmentUnsynced(f) ? "device" : "synced")
  }

  const flush = async () => {
    window.clearTimeout(timer.current)
    const p = pending.current
    pending.current = null
    if (!p) return
    if (p.text.trim() === "") {
      // Emptied: an empty fragment isn't worth keeping.
      if (saved.current.has(p.id)) await store.removeFragment(p.id)
    } else {
      await store.saveFragment(p.id, p.text)
      if (!saved.current.has(p.id)) {
        saved.current.add(p.id)
        if (p.id === currentId.current) onSaved(p.id)
      }
    }
    engine.kick(500)
    await refreshState(p.id)
  }

  const schedule = (id: string, next: string) => {
    pending.current = { id, text: next }
    setState("saving")
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => void flush(), SAVE_MS)
  }

  // Load an existing fragment, or save shared text at once.
  useEffect(() => {
    if (existingId) {
      void store.getFragment(existingId).then((f) => {
        if (f) {
          saved.current.add(existingId)
          setText(f.text)
          void refreshState(existingId)
        }
        setLoaded(true)
      })
    } else if (shared?.trim()) {
      pending.current = { id: fragmentId, text: shared.slice(0, MAX_FRAGMENT_LENGTH) }
      void flush()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (loaded) box.current?.focus()
  }, [loaded, fragmentId])

  // Synced in the background: show it.
  useEffect(() => store.subscribeFragments(() => {
    if (!pending.current) void refreshState(fragmentId)
  }), [store, fragmentId])

  // Leaving the app: write now, not after the pause.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") void flush()
    }
    document.addEventListener("visibilitychange", onHide)
    window.addEventListener("pagehide", onHide)
    return () => {
      document.removeEventListener("visibilitychange", onHide)
      window.removeEventListener("pagehide", onHide)
      void flush()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const leaving = useRef(false)
  const done = async () => {
    if (leaving.current) return // a second tap must not push a second history entry
    leaving.current = true
    try {
      await flush()
    } catch (err) {
      leaving.current = false
      throw err
    }
    onDone()
  }

  /** Straight on to the next one: the last one saves in the background, the keyboard stays up. */
  const another = () => {
    void flush()
    const id = newId("f_")
    currentId.current = id
    setFragmentId(id)
    setText("")
    setState("empty")
    onNew()
    box.current?.focus()
  }

  const label = { empty: "", saving: "Saving…", device: status.connection === "online" ? "Saved · syncing" : "Saved on this device", synced: "Saved" }[state]

  return (
    <div className="app">
      <div className="chrome">
        <header className="topbar">
          <button type="button" className="back-btn" onClick={() => void done()}>‹ Inbox</button>
          <div className="topbar-actions">
            <span className="capture-state" aria-live="polite">{label}</span>
          </div>
        </header>
        <StatusBanner status={status} />
      </div>
      <main className="page capture">
        <textarea
          ref={box}
          className="capture-box"
          aria-label="Fragment"
          placeholder="Jot it down…"
          value={text}
          maxLength={MAX_FRAGMENT_LENGTH}
          disabled={!loaded}
          onChange={(e) => {
            setText(e.target.value)
            schedule(fragmentId, e.target.value)
          }}
        />
        <div className="capture-actions">
          {/* preventDefault on press keeps focus (and the phone's keyboard) in the box. */}
          <button type="button" className="secondary-btn" onMouseDown={(e) => e.preventDefault()} onClick={another} disabled={text.trim() === ""}>+ Another</button>
          <button type="button" className="primary-btn" onClick={() => void done()}>Done</button>
        </div>
      </main>
    </div>
  )
}
