import type { AccessToken, NewAccessToken } from "@pocketpress/schema"
import { useEffect, useState } from "react"
import { useConfirm } from "./Confirm.tsx"
import { api, AuthProblem } from "./api.ts"

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })

/** Assistants that connect over MCP: apps the writer let in, and access tokens to copy. */
export const Assistants = ({ onBack }: { onBack: () => void }) => {
  const [ask, confirmSheet] = useConfirm()
  const [tokens, setTokens] = useState<ReadonlyArray<AccessToken> | null>(null)
  const [name, setName] = useState("Claude")
  const [created, setCreated] = useState<NewAccessToken | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState<string | null>(null)
  const mcpUrl = `${window.location.origin}/mcp`

  const load = () =>
    api.listTokens().then(setTokens, () => setError("Can't reach the server. Connect to manage assistants."))
  useEffect(() => {
    void load()
  }, [])

  const create = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      setCreated(await api.createToken(name.trim()))
      await load()
    } catch (err) {
      setError(err instanceof AuthProblem ? err.message : "Can't reach the server. Try again.")
    } finally {
      setBusy(false)
    }
  }

  const revoke = async (t: AccessToken) => {
    const action = t.app ? "Disconnect" : "Revoke"
    if (!(await ask({ title: `${action} “${t.name}”?`, message: "Assistants using it stop working right away.", action }))) return
    try {
      await api.revokeToken(t.tokenId)
      if (created?.tokenId === t.tokenId) setCreated(null)
      await load()
    } catch {
      setError("Can't reach the server. Try again.")
    }
  }

  const copy = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(label)
      setTimeout(() => setCopied(null), 1500)
    } catch {
      /* select-and-copy by hand still works */
    }
  }

  const claudeCommand = created
    ? `claude mcp add --transport http pocketpress ${mcpUrl} --header "Authorization: Bearer ${created.token}"`
    : ""

  return (
    <div className="app">
      <div className="chrome">
        <header className="topbar">
          <button type="button" className="back-btn" onClick={onBack}>‹ Posts</button>
        </header>
      </div>
      <main className="page assistants">
        <h1>Assistants</h1>
        <p className="lede">
          Connect an AI assistant such as Claude over MCP. It can read your posts, start drafts and suggest
          versions or other wordings. It can't change or delete anything you wrote: its suggestions sit next
          to your text, marked AI, until you pick one.
        </p>
        <p>In an app with a Connect button, give it this address: <code>{mcpUrl}</code>. For anything else, make a token.</p>

        {created ? (
          <section className="token-created" aria-label="New token">
            <h2>Token for “{created.name}”</h2>
            <p>Copy it now. It won't be shown again.</p>
            <code className="secret" data-testid="new-token">{created.token}</code>
            <button type="button" className="primary-btn" onClick={() => void copy("token", created.token)}>
              {copied === "token" ? "Copied" : "Copy token"}
            </button>
            <h3>Connect</h3>
            <p>Server URL: <code>{mcpUrl}</code>, with the header <code>Authorization: Bearer &lt;token&gt;</code>.</p>
            <p>Claude Code:</p>
            <code className="secret">{claudeCommand}</code>
            <button type="button" className="link-btn" onClick={() => void copy("command", claudeCommand)}>
              {copied === "command" ? "Copied" : "Copy command"}
            </button>
            <button type="button" className="link-btn" onClick={() => setCreated(null)}>Done</button>
          </section>
        ) : (
          <form onSubmit={(e) => void create(e)} className="token-form">
            <label className="field">
              <span>Name</span>
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required />
            </label>
            <button type="submit" className="primary-btn" disabled={busy || !name.trim()}>Create access token</button>
          </form>
        )}
        {error && <p className="form-error" role="alert">{error}</p>}

        <h2>Connected</h2>
        {tokens === null ? (
          error ? null : <p className="loading-note">Loading…</p>
        ) : tokens.length === 0 ? (
          <p className="posts-empty">No assistants connected.</p>
        ) : (
          <ul className="token-list">
            {tokens.map((t) => (
              <li key={t.tokenId}>
                <div>
                  <span className="token-name">{t.name}</span>
                  <span className="post-meta">
                    {t.app && `${t.app.host} · ${t.app.suggests ? "reads and suggests" : "reads only"} · `}
                    {t.app ? "Connected" : "Created"} {when(t.createdAt)} · {t.lastUsedAt ? `last used ${when(t.lastUsedAt)}` : "never used"}
                  </span>
                </div>
                <button type="button" className="post-delete" aria-label={`${t.app ? "Disconnect" : "Revoke"} ${t.name}`} onClick={() => void revoke(t)}>{t.app ? "Disconnect" : "Revoke"}</button>
              </li>
            ))}
          </ul>
        )}
      </main>
      {confirmSheet}
    </div>
  )
}
