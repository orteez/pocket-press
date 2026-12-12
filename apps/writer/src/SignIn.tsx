import { useState } from "react"
import { api, AuthProblem } from "./api.ts"

type Phase = { kind: "form" } | { kind: "sending" } | { kind: "sent"; email: string; devLink?: string }

/** Email in, link out. No passwords. */
export const SignIn = ({ notice }: { notice?: string | undefined }) => {
  const [email, setEmail] = useState("")
  const [phase, setPhase] = useState<Phase>({ kind: "form" })
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    setPhase({ kind: "sending" })
    try {
      const { devLink } = await api.requestLink(email.trim())
      setPhase(devLink ? { kind: "sent", email: email.trim(), devLink } : { kind: "sent", email: email.trim() })
    } catch (err) {
      setError(err instanceof AuthProblem ? err.message : "Can't reach the server. Check your connection and try again.")
      setPhase({ kind: "form" })
    }
  }

  return (
    <div className="app">
      <div className="chrome">
        <header className="topbar">
          <span className="brand">PocketPress</span>
        </header>
      </div>
      <main className="page sign-in">
        {notice && <p className="notice" role="status">{notice}</p>}
        {phase.kind === "sent" ? (
          <>
            {phase.devLink ? (
              <>
                <h1>Your sign-in link</h1>
                <p>For <strong>{phase.email}</strong>. It works once, for 15 minutes.</p>
                <div className="dev-link" role="alert">
                  <p>
                    <strong>Test mode: no email service on this server.</strong> The link is shown here instead of
                    emailed. Anyone who can reach this server can sign in as any email, so don't use it for anything private.
                  </p>
                  <a className="primary-btn" href={phase.devLink}>Open sign-in link</a>
                </div>
              </>
            ) : (
              <>
                <h1>Check your email</h1>
                <p>We sent a sign-in link to <strong>{phase.email}</strong>. It works once, for 15 minutes.</p>
              </>
            )}
            <button type="button" className="link-btn" onClick={() => setPhase({ kind: "form" })}>Use a different email</button>
          </>
        ) : (
          <form onSubmit={(e) => void submit(e)}>
            <h1>Sign in</h1>
            <p>We'll email you a link. No password needed.</p>
            <label className="field">
              <span>Email</span>
              <input type="email" inputMode="email" autoComplete="email" autoCapitalize="none" required
                value={email} onChange={(e) => setEmail(e.target.value)} />
            </label>
            {error && <p className="form-error" role="alert">{error}</p>}
            <button type="submit" className="primary-btn" disabled={phase.kind === "sending"}>
              {phase.kind === "sending" ? "Sending…" : "Send sign-in link"}
            </button>
          </form>
        )}
      </main>
    </div>
  )
}
