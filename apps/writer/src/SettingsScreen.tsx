import { useState } from "react"
import { useEngineStatus } from "./account.tsx"
import { api } from "./api.ts"
import { PasskeysSection } from "./PasskeysSection.tsx"
import { hapticsEnabled, setHapticsEnabled, tick } from "./haptics.ts"
import { setVersionMark, VERSION_MARKS, versionMark } from "./versionMark.ts"

/** Preferences that follow the writer to every device. For now: whether AI is part of PocketPress. */
export const SettingsScreen = ({ ai, onAi, onBack }: { ai: boolean; onAi: (on: boolean) => void; onBack: () => void }) => {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [haptics, setHaptics] = useState(hapticsEnabled)
  const [mark, setMark] = useState(versionMark)
  /** This server also has its own AI (Editor's read and suggestions), not only assistants the writer connects. */
  const serverAi = useEngineStatus().ai

  const toggle = async (on: boolean) => {
    setBusy(true)
    setError(null)
    try {
      // The server decides: it's what lets assistants in or turns them away.
      await api.updateSettings({ ai: on })
      onAi(on)
    } catch {
      setError("Can't reach the server, so this didn't change. Connect and try again.")
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="app">
      <div className="chrome">
        <header className="topbar">
          <button type="button" className="back-btn" onClick={onBack}>‹ Back</button>
        </header>
      </div>
      <main className="page settings-screen">
        <h1>Settings</h1>
        <h2 className="section-title">AI</h2>
        <label className="switch-row">
          <span className="switch-text">
            <span className="switch-title">{serverAi ? "AI help" : "AI assistants"}</span>
            <span className="switch-hint">{serverAi ? "Editor's read, wording suggestions, fixes, and assistants like Claude connecting to your posts." : "Let assistants like Claude connect to your posts and suggest versions."}</span>
          </span>
          <input type="checkbox" role="switch" checked={ai} disabled={busy} onChange={(e) => { tick(); void toggle(e.target.checked) }} />
        </label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <p className="account-note">
          {ai
            ? "On: you can connect assistants from the Assistants screen. They read your posts and add versions; they never overwrite your words."
            : "Off: the Assistants screen is hidden and connected assistants are turned away until you switch this back on. Your tokens are kept. Versions an assistant already added stay in your posts."}
          {serverAi && (ai
            ? " Editor's read, wording suggestions and fixing mistakes send text from a post to the AI only when you ask."
            : " Editor's read, wording suggestions and fixing mistakes are off too, and will ask your permission again.")}
        </p>
        <h2 className="section-title">Versions</h2>
        <div className="choice-list" role="radiogroup" aria-label="Version mark">
          <p className="account-note">How a block with versions is marked. Only on this device.</p>
          {VERSION_MARKS.map((m) => (
            <label key={m.id} className="switch-row">
              <span className="switch-text">
                <span className="switch-title">{m.title}</span>
                <span className="switch-hint">{m.hint}</span>
              </span>
              <input type="radio" name="version-mark" value={m.id} checked={mark === m.id}
                onChange={() => { setMark(m.id); setVersionMark(m.id); tick() }} />
            </label>
          ))}
        </div>
        <h2 className="section-title">Feel</h2>
        <label className="switch-row">
          <span className="switch-text">
            <span className="switch-title">Haptic feedback</span>
            <span className="switch-hint">A light buzz for swipes, toggles and publishing. Only on this device.</span>
          </span>
          <input type="checkbox" role="switch" checked={haptics}
            onChange={(e) => { setHaptics(e.target.checked); setHapticsEnabled(e.target.checked); tick() }} />
        </label>
        <PasskeysSection />
      </main>
    </div>
  )
}
