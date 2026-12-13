import type { ServerStatus } from "@pocketpress/schema"
import { useEffect, useState } from "react"
import { api, AuthProblem } from "./api.ts"

type Phase = { kind: "form" } | { kind: "sending" } | { kind: "sent"; email: string; devLink?: string }

const GOOGLE_LOGO = (
  <svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true">
    <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13.6 17.7 9.5 24 9.5z" />
    <path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.5 5.8c4.4-4.1 7.1-10.1 7.1-17.5z" />
    <path fill="#FBBC05" d="M10.5 28.7A14.5 14.5 0 0 1 9.5 24c0-1.6.3-3.2.8-4.7l-7.9-6.1A24 24 0 0 0 0 24c0 3.9.9 7.5 2.6 10.8l7.9-6.1z" />
    <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.5-5.8c-2.1 1.4-4.8 2.3-8.4 2.3-6.3 0-11.6-4.1-13.5-9.8l-7.9 6.1C6.5 42.6 14.6 48 24 48z" />
  </svg>
)
const APPLE_LOGO = (
  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
    <path fill="currentColor" d="M16.4 12.6c0-2.5 2-3.7 2.1-3.8-1.2-1.7-3-1.9-3.6-2-1.5-.2-3 .9-3.8.9-.8 0-2-.9-3.3-.9-1.7 0-3.3 1-4.1 2.5-1.8 3.1-.5 7.6 1.3 10.1.9 1.2 1.9 2.6 3.2 2.5 1.3-.1 1.8-.8 3.3-.8s2 .8 3.3.8c1.4 0 2.3-1.2 3.1-2.4 1-1.4 1.4-2.8 1.4-2.9-.1 0-2.9-1.1-2.9-4zM14 5.300c.7-.8 1.2-2 1-3.2-1 0-2.3.7-3 1.5-.7.7-1.2 1.9-1.1 3.1 1.2.1 2.3-.6 3.1-1.400z" />
  </svg>
)

/** A provider button, or the email box: either way no password. */
export const SignIn = ({ notice }: { notice?: string | undefined }) => {
  const [email, setEmail] = useState("")
  const [phase, setPhase] = useState<Phase>({ kind: "form" })
  const [error, setError] = useState<string | null>(null)
  const [providers, setProviders] = useState<ServerStatus["signIn"]>([])
  useEffect(() => {
    api.status().then((s) => setProviders(s.signIn), () => {})
  }, [])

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
            {providers.length > 0 && (
              <div className="social">
                {providers.includes("google") && <a className="social-btn" href="/api/auth/google/start">{GOOGLE_LOGO}Continue with Google</a>}
                {providers.includes("apple") && <a className="social-btn is-apple" href="/api/auth/apple/start">{APPLE_LOGO}Continue with Apple</a>}
                <p className="or">or get a link by email</p>
              </div>
            )}
            {providers.length === 0 && <p>We'll email you a link. No password needed.</p>}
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
