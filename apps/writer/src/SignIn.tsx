import { lsGet, lsSet } from "./safeStorage.ts"
import { DEV_EMAIL, type ServerStatus } from "@pocketpress/schema"
import { useEffect, useState } from "react"
import { api, AuthProblem } from "./api.ts"
import { passkeysSupported } from "./passkeySupport.ts"

type Phase = { kind: "form" } | { kind: "sending" } | { kind: "passkey" } | { kind: "sent"; email: string; devLink?: string; created: boolean }
/** A link by email, email and password, or a new account (email and a new password, confirmed by link). */
type Mode = "link" | "password" | "create"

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

const STATUS_KEY = "pp.status"
type Known = Pick<ServerStatus, "signIn" | "signUps" | "passkeys">
const readStatus = (): Known | null => {
  try {
    return JSON.parse(lsGet(STATUS_KEY) ?? "null") as Known | null
  } catch {
    return null
  }
}
const saveStatus = (s: Known) => {
  try {
    lsSet(STATUS_KEY, JSON.stringify({ signIn: s.signIn, signUps: s.signUps, passkeys: s.passkeys }))
  } catch {}
}

const MARK = (
  <svg viewBox="0 0 512 512" width="56" height="56" aria-hidden="true">
    <rect width="512" height="512" rx="112" fill="#c2410c" />
    <rect x="132" y="150" width="200" height="250" rx="22" fill="#fff" opacity=".55" transform="rotate(-8 232 275)" />
    <rect x="180" y="112" width="200" height="250" rx="22" fill="#fff" />
    <rect x="214" y="160" width="132" height="16" rx="8" fill="#c2410c" />
    <rect x="214" y="200" width="100" height="16" rx="8" fill="#c2410c" opacity=".5" />
    <rect x="214" y="240" width="120" height="16" rx="8" fill="#c2410c" opacity=".5" />
  </svg>
)

const POINTS: ReadonlyArray<readonly [title: string, text: string]> = [
  ["Works offline", "Your drafts live on your phone and sync when you're back online."],
  ["Keep every version", "Hold alternative wordings side by side, and choose later."],
  ["A blog that's yours", "Publish in one tap, with RSS and an address of your own."],
  ["AI only if you want it", "Assistants can suggest versions, never overwrite your words. Switch them off in Settings."]
]

/** What PocketPress is, for someone who just arrived. */
const Hero = () => (
  <section className="hero">
    {MARK}
    <h1 className="hero-title">Write on your phone. Keep every version.</h1>
    <p className="hero-lede">A calm place to write that works offline, and publishes to a blog you own.</p>
    <ul className="hero-points">
      {POINTS.map(([title, text]) => (
        <li key={title}><strong>{title}</strong><span>{text}</span></li>
      ))}
    </ul>
  </section>
)

/**
 * The last step of creating an account or resetting a password: the emailed link only works with
 * the password that was chosen, so a link someone else asked for can't set a password on your account.
 */
const FinishPassword = ({ token, notice }: { token: string; notice?: string | undefined }) => {
  const [password, setPassword] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await api.verify(token, password)
      window.location.assign("/")
    } catch (err) {
      setError(err instanceof AuthProblem ? err.message : "Can't reach the server. Check your connection and try again.")
      setBusy(false)
    }
  }
  return (
    <form onSubmit={(e) => void submit(e)}>
      <h1>Finish with your password</h1>
      <p>{notice ?? "This link also sets your password. Type the password you chose to finish."} If you didn't ask to set a password, close this page: nothing changes.</p>
      <label className="field">
        <span>Password</span>
        <input type="password" required maxLength={200} autoComplete="new-password" autoFocus
          value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <button type="submit" className="primary-btn" disabled={busy}>{busy ? "Signing in…" : "Finish"}</button>
    </form>
  )
}

/** Local testing only (server started with DEV_TOOLS=1): sign in with one tap, no link. */
const DevSignIn = () => {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const go = async (seed: boolean) => {
    setBusy(true)
    setError(null)
    try {
      await api.devSignIn({ seed })
      window.location.assign("/")
    } catch (err) {
      setError(err instanceof AuthProblem ? err.message : "Can't reach the server.")
      setBusy(false)
    }
  }
  return (
    <section className="dev-tools" aria-labelledby="dev-tools-title">
      <h2 id="dev-tools-title">Local testing</h2>
      <p>Dev tools are on (<code>DEV_TOOLS=1</code>). Skip the email link and sign in as <code>{DEV_EMAIL}</code>.</p>
      <div className="dev-tools-actions">
        <button type="button" className="primary-btn" disabled={busy} onClick={() => void go(true)}>Test sign-in with sample posts</button>
        <button type="button" className="secondary-btn" disabled={busy} onClick={() => void go(false)}>Test sign-in, empty account</button>
      </div>
      {error && <p className="form-error">{error}</p>}
    </section>
  )
}

/** Email is failing for everyone. Says nothing about the address typed: the server doesn't tell, and nor may this. */
const EmailTrouble = ({ known }: { known: Known | null }) => {
  const ways = [
    ...(passkeysSupported() && known?.passkeys !== false ? ["a passkey"] : []), "your password",
    ...(known?.signIn ?? []).map((p) => (p === "google" ? "Google" : "Apple"))
  ]
  const last = ways.pop()
  return (
    <p className="invite-note" role="status">
      We're having trouble sending email right now, so a link may not arrive. You can still sign in with {ways.length > 0 ? `${ways.join(", ")} or ${last}` : last}, if you've used it here before.
    </p>
  )
}
/** The server notices email failing within this long of someone asking for a link. */
const EMAIL_CHECK_MS = 12_000

/** Google or Apple, a link by email, or email and password. */
export const SignIn = ({ notice, passwordLink }: { notice?: string | undefined; passwordLink?: string | undefined }) => {
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [mode, setMode] = useState<Mode>("link")
  const [phase, setPhase] = useState<Phase>({ kind: "form" })
  const [error, setError] = useState<string | null>(null)
  // What the server offered last time, so a returning visitor sees the buttons at once; the
  // first visit reserves their space (see `.social.is-pending`) rather than pushing the form down.
  const [known, setKnown] = useState(() => readStatus())
  // Not remembered like `known`: the shortcuts show only while the server says they work.
  const [devTools, setDevTools] = useState(false)
  const [emailFailing, setEmailFailing] = useState(false)
  useEffect(() => {
    api.status().then((s) => { saveStatus(s); setKnown(s); setDevTools(s.devTools === true); setEmailFailing(s.emailFailing === true) }, () => setKnown((k) => k ?? { signIn: [], signUps: "open" }))
  }, [])
  const waiting = phase.kind === "sent" && !phase.devLink
  useEffect(() => {
    if (!waiting) return
    const timer = setTimeout(() => void api.status().then((s) => setEmailFailing(s.emailFailing === true), () => {}), EMAIL_CHECK_MS)
    return () => clearTimeout(timer)
  }, [waiting])
  const providers = known?.signIn ?? []
  const signUps = known?.signUps ?? "open"

  const fail = (err: unknown) => {
    setError(err instanceof AuthProblem ? err.message : "Can't reach the server. Check your connection and try again.")
    setPhase({ kind: "form" })
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    setPhase({ kind: "sending" })
    const address = email.trim()
    try {
      if (mode === "password") {
        await api.signInWithPassword(address, password)
        // The session cookie is set; load the app as that user.
        window.location.assign("/")
        return
      }
      const { devLink } = mode === "create" ? await api.register(address, password) : await api.requestLink(address)
      setPhase({ kind: "sent", email: address, created: mode === "create", ...(devLink ? { devLink } : {}) })
    } catch (err) {
      fail(err)
    }
  }

  const withPasskey = async () => {
    setError(null)
    setPhase({ kind: "passkey" })
    try {
      await (await import("./passkeys.ts")).signInWithPasskey()
      window.location.assign("/")
    } catch (err) {
      fail(err)
    }
  }

  const switchTo = (next: Mode) => {
    setMode(next)
    setError(null)
    setPassword("")
  }

  return (
    <div className="app">
      <div className="chrome">
        <header className="topbar">
          <span className="brand">PocketPress</span>
        </header>
      </div>
      <main className="page sign-in">
        {passwordLink ? <FinishPassword token={passwordLink} notice={notice} /> : <>
        {notice && <p className="notice" role="status">{notice}</p>}
        {phase.kind !== "sent" && <Hero />}
        {phase.kind !== "sent" && devTools && <DevSignIn />}
        {phase.kind === "sent" ? (
          <>
            {phase.devLink ? (
              <>
                <h1>{phase.created ? "Confirm your email" : "Your sign-in link"}</h1>
                <p>For <strong>{phase.email}</strong>. It works once, for 15 minutes.{phase.created && " Open it, then type your password again to finish."}</p>
                <div className="dev-link" role="alert">
                  <p>
                    <strong>Test mode: no email service on this server.</strong> The link is shown here instead of
                    emailed. Anyone who can reach this server can sign in as any email, so don't use it for anything private.
                  </p>
                  <a className="primary-btn" href={phase.devLink}>{phase.created ? "Confirm email and sign in" : "Open sign-in link"}</a>
                </div>
              </>
            ) : (
              <>
                <h1>Check your email</h1>
                <p>
                  We sent a {phase.created ? "link to confirm your email" : "sign-in link"} to <strong>{phase.email}</strong>. It works once, for 15 minutes.
                  {phase.created && " Open it, then type your password again to finish."}
                </p>
              </>
            )}
            {waiting && emailFailing && <EmailTrouble known={known} />}
            <button type="button" className="link-btn" onClick={() => { setPhase({ kind: "form" }); setPassword("") }}>Use a different email</button>
          </>
        ) : (
          <form onSubmit={(e) => void submit(e)}>
            <h2 className="form-title">{mode === "create" ? "Create account" : "Sign in"}</h2>
            {known === null && <div className="social is-pending" aria-hidden="true"><span className="social-btn" /><span className="social-btn" /><p className="or">&nbsp;</p></div>}
            {providers.length > 0 && (
              <div className="social">
                {providers.includes("google") && <a className="social-btn" href="/api/auth/google/start">{GOOGLE_LOGO}Continue with Google</a>}
                {providers.includes("apple") && <a className="social-btn is-apple" href="/api/auth/apple/start">{APPLE_LOGO}Continue with Apple</a>}
                <p className="or">{mode === "link" ? "or get a link by email" : mode === "create" ? "or create an account with a password" : "or use a password"}</p>
              </div>
            )}
            {signUps !== "open" && (
              <p className="invite-note" role="note">
                {signUps === "invite"
                  ? "PocketPress is invite only for now. If you've been invited, sign in with the email you were invited at."
                  : "New sign-ups are closed. If you already have an account, sign in as usual."}
              </p>
            )}
            {emailFailing && <EmailTrouble known={known} />}
            {known !== null && providers.length === 0 && mode === "link" && <p>We'll email you a link. No password needed.</p>}
            {mode === "create" && <p>Choose a password. We'll email a link to confirm it's you.</p>}
            <label className="field">
              <span>Email</span>
              <input type="email" inputMode="email" autoComplete="email" autoCapitalize="none" required
                value={email} onChange={(e) => setEmail(e.target.value)} />
            </label>
            {mode !== "link" && (
              <label className="field">
                <span>Password</span>
                <input type="password" required minLength={mode === "create" ? 8 : undefined} maxLength={200}
                  autoComplete={mode === "create" ? "new-password" : "current-password"}
                  value={password} onChange={(e) => setPassword(e.target.value)} />
                {mode === "create" && <span className="field-hint">At least 8 characters. A few random words is stronger than symbols.</span>}
              </label>
            )}
            {error && <p className="form-error" role="alert">{error}</p>}
            <button type="submit" className="primary-btn" disabled={phase.kind !== "form"}>
              {phase.kind === "sending" ? (mode === "password" ? "Signing in…" : "Sending…") : mode === "create" ? "Create account" : mode === "password" ? "Sign in" : "Send sign-in link"}
            </button>
            {/* Shown until the server says it has no passkeys, so it doesn't push the links below it down when the answer comes. */}
            {passkeysSupported() && known?.passkeys !== false && mode !== "create" && (
              <button type="button" className="secondary-btn passkey-btn" disabled={phase.kind !== "form"} onClick={() => void withPasskey()}>
                {phase.kind === "passkey" ? "Waiting for your passkey…" : "Sign in with a passkey"}
              </button>
            )}
            <div className="sign-in-mode">
              {mode !== "link" && <button type="button" className="link-btn" onClick={() => switchTo("link")}>{mode === "password" ? "Forgot password? Email me a link" : "Email me a sign-in link instead"}</button>}
              {mode !== "password" && <button type="button" className="link-btn" onClick={() => switchTo("password")}>Sign in with a password</button>}
              {mode !== "create" && signUps !== "closed" && <button type="button" className="link-btn" onClick={() => switchTo("create")}>Create an account</button>}
            </div>
          </form>
        )}
        </>}
        <p className="legal-note">By continuing you agree to the <a href="/terms">Terms</a> and <a href="/privacy">Privacy Policy</a>.</p>
      </main>
    </div>
  )
}
