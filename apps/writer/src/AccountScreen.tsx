import type { AccessToken, Publication } from "@pocketpress/schema"
import { type ComponentType, useEffect, useState } from "react"
import { useAccount, useEngineStatus } from "./account.tsx"
import { cachedAdmin, cachedOwner, emailTrouble, refreshAdmin } from "./adminCache.ts"
import { api, AuthProblem } from "./api.ts"
import { ago } from "./ago.ts"
import { rememberLook } from "./export/look.ts"
import { download, wordsIn, wordsLabel } from "./postText.ts"

interface Stats {
  readonly posts: number
  readonly archived: number
  readonly words: number
  readonly fragments: number
  readonly unsynced: number
}

const memberSince = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "long", year: "numeric" })

/** Who is signed in, what they've written, and the ways out: export and sign out. */
export const AccountScreen = ({ memberSinceIso, ai, onInvites, onReports, onUsers, onDeleted, onBack, onBlog, onAssistants, onInbox, onSettings, onSignOut }: {
  ai: boolean
  onSettings: () => void
  onInvites: () => void
  onReports: () => void
  onUsers: () => void
  /** The server erased the account: wipe this device and show sign-in. */
  onDeleted: () => void
  memberSinceIso: string
  onBack: () => void
  onBlog: () => void
  onAssistants: () => void
  onInbox: () => void
  onSignOut: () => void
}) => {
  const { email, store, ghost } = useAccount()
  const status = useEngineStatus()
  const [stats, setStats] = useState<Stats | null>(null)
  /** From the server: null while unknown or offline. */
  const [published, setPublished] = useState<ReadonlyArray<Publication> | null>(null)
  /** Whether the Invites row shows: the server decides, and the last answer is remembered so the row never pops in. */
  const [admin, setAdmin] = useState(() => cachedAdmin(email) === true)
  /** The owner gets god mode. */
  const [owner, setOwner] = useState(() => cachedOwner(email))
  /** Admins: what to say when the server's email is failing. */
  const [trouble, setTrouble] = useState<string | null>(null)
  /** Pending invites, once the server has said. */
  const [pendingInvites, setPendingInvites] = useState<number | null>(null)
  const [tokens, setTokens] = useState<ReadonlyArray<AccessToken> | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [typed, setTyped] = useState("")
  const [deleting, setDeleting] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  /** Import's part of the screen, once asked for. */
  const [Import, setImport] = useState<ComponentType<{ onImported: () => void }> | null>(null)
  /** Goes up after an import, to count again. */
  const [imports, setImports] = useState(0)

  useEffect(() => {
    let live = true
    const load = async () => {
      const [records, fragments] = await Promise.all([store.all(), store.fragments()])
      const posts = records.filter((r) => !r.deleted)
      if (!live) return
      setStats({
        posts: posts.filter((r) => !r.archived).length,
        archived: posts.filter((r) => r.archived).length,
        words: posts.reduce((n, r) => n + wordsIn(r.blocks), 0),
        fragments: fragments.filter((f) => f.usedIn === null && !f.deleted).length,
        unsynced: posts.filter((r) => r.synced.serverEpoch === null || r.synced.remoteVersion === null).length
      })
    }
    void load()
    return () => { live = false }
  }, [store, imports])

  useEffect(() => {
    let live = true
    const publications = api.listPublished()
    publications.then((p) => live && setPublished(p), () => {})
    // Kept on the device so an export made offline has the blog's theme and addresses.
    Promise.all([api.getBlog(), publications]).then(([blog, p]) => (live ? rememberLook(store, blog, p) : undefined)).catch(() => {})
    void refreshAdmin(email).then((access) => {
      if (!live || access === null) return
      setAdmin(access.admin)
      setTrouble(emailTrouble(access))
      setOwner(cachedOwner(email))
      if (access.admin) api.listInvites().then((list) => live && list && setPendingInvites(list.filter((i) => i.usedAt === undefined && Date.parse(i.expiresAt) > Date.now()).length), () => {})
    })
    if (ai) api.listTokens().then((t) => live && setTokens(t), () => {})
    return () => { live = false }
  }, [store, ai, email])

  const exportAll = async (format: "zip" | "md" | "json") => {
    setProblem(null)
    try {
      const { exportFiles, markdownOf, recallLook, zip } = await import("./export/index.ts")
      const posts = (await store.all()).filter((r) => !r.deleted).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
      const now = new Date()
      const day = now.toISOString().slice(0, 10)
      if (format === "zip") {
        // The email list lives only on the server. Offline, the rest still exports, and says what's missing.
        const list = await api.listSubscribers(8_000).catch(() => null)
        download(`pocketpress-${day}.zip`, "application/zip", zip(exportFiles(posts, await recallLook(store), now, list?.subscribers), now))
        if (!list) setProblem("Exported without your email subscribers: the server couldn't be reached.")
      } else if (format === "json") {
        download(`pocketpress-${day}.json`, "application/json", JSON.stringify(posts.map((r) => ({
          postId: r.postId, title: r.title, tags: r.tags ?? [], archived: r.archived ?? false, updatedAt: r.updatedAt,
          markdown: markdownOf(r), blocks: r.blocks
        })), null, 2))
      } else {
        download(`pocketpress-${day}.md`, "text/markdown", posts.map((r) => markdownOf(r)).join("\n---\n\n"))
      }
    } catch {
      setProblem("Couldn't make the export. Reload the app and try again.")
    }
  }

  const openImport = async () => {
    setProblem(null)
    try {
      const { ImportPanel } = await import("./import/index.ts")
      setImport(() => ImportPanel)
    } catch {
      setProblem("Couldn't open import. Connect, reload the app and try again.")
    }
  }

  /** Everything the server holds, as one JSON file. */
  const downloadServerCopy = async () => {
    setProblem(null)
    try {
      const data = await api.exportAccount()
      download(`pocketpress-account-${new Date().toISOString().slice(0, 10)}.json`, "application/json", JSON.stringify(data, null, 2))
    } catch {
      setProblem("Can't reach the server. Connect to download your data.")
    }
  }

  const deleteAccount = async () => {
    setDeleting(true)
    setProblem(null)
    try {
      await api.deleteAccount(typed.trim())
      onDeleted()
    } catch (err) {
      setProblem(err instanceof AuthProblem ? err.message : "Can't reach the server. Nothing was deleted; try again when you're online.")
      setDeleting(false)
    }
  }

  const connection = status.connection === "online"
    ? status.storage === "memory" ? "Connected · test mode (server drafts reset on restart)" : "Connected"
    : status.connection === "offline" ? "Offline · changes are kept on this device" : "Connecting…"

  const stat = (value: string | number | null, label: string) => (
    <div className="stat"><span className="stat-value">{value ?? "–"}</span><span className="stat-label">{label}</span></div>
  )

  return (
    <div className="app">
      <div className="chrome">
        <header className="topbar">
          <button type="button" className="back-btn" onClick={onBack}>‹ Posts</button>
        </header>
      </div>
      <main className="page account-screen">
        <div className="profile">
          <span className="avatar" aria-hidden="true">{email.slice(0, 1).toUpperCase()}</span>
          <div className="profile-text">
            <h1 className="profile-email">{email}</h1>
            <p className="profile-meta">Member since {memberSince(memberSinceIso)}</p>
          </div>
        </div>

        <h2 className="section-title">Your writing</h2>
        <div className="stats">
          {stat(stats?.posts ?? null, stats?.posts === 1 ? "post" : "posts")}
          {stat(stats ? stats.words.toLocaleString() : null, "words")}
          {stat(published?.length ?? null, "published")}
          {stat(stats?.archived ?? null, "archived")}
          {stat(stats?.fragments ?? null, stats?.fragments === 1 ? "idea in inbox" : "ideas in inbox")}
          {ai && stat(tokens?.length ?? null, tokens?.length === 1 ? "assistant" : "assistants")}
        </div>

        <h2 className="section-title">This device</h2>
        <p className="account-note" role="status">{connection}</p>
        {stats && stats.unsynced > 0 && <p className="account-note">{stats.unsynced === 1 ? "1 post hasn't" : `${stats.unsynced} posts haven't`} reached the server yet.</p>}
        {published && published.length > 0 && (
          <p className="account-note">Last published {ago(published.map((p) => p.updatedAt).sort().at(-1)!)}.</p>
        )}

        <h2 className="section-title">Go to</h2>
        <ul className="menu-list">
          <li><button type="button" onClick={onBlog}>Blog <span className="menu-hint">name, address, theme, series</span></button></li>
          <li><button type="button" onClick={onInbox}>Inbox <span className="menu-hint">{stats ? `${stats.fragments} waiting` : ""}</span></button></li>
          {ai && <li><button type="button" onClick={onAssistants}>Assistants <span className="menu-hint">{tokens ? `${tokens.length} connected` : "AI over MCP"}</span></button></li>}
          {admin && <li><button type="button" onClick={onInvites}>Invites <span className="menu-hint">{pendingInvites === null ? "" : `${pendingInvites} pending`}</span></button></li>}
          {owner && !ghost && <li><button type="button" onClick={onUsers}>God mode <span className="menu-hint">view any account, read-only</span></button></li>}
          {admin && <li><button type="button" onClick={onReports}>Reports <span className="menu-hint">blogs readers flagged</span></button></li>}
          <li><button type="button" onClick={onSettings}>Settings <span className="menu-hint">{ai ? "AI on" : "AI off"}</span></button></li>
        </ul>
        {trouble && <p className="form-error" role="alert">{trouble}</p>}

        <h2 className="section-title">Your data</h2>
        <p className="account-note">Everything you've written, as it is on this device, archived posts included.</p>
        <div className="export-row">
          <button type="button" className="secondary-btn" onClick={() => void exportAll("zip")}>Export everything (.zip)</button>
        </div>
        <div className="export-row">
          <button type="button" className="secondary-btn" onClick={() => void exportAll("md")}>Export Markdown</button>
          <button type="button" className="secondary-btn" onClick={() => void exportAll("json")}>Export JSON</button>
        </div>

        <div className="export-row">
          <button type="button" className="secondary-btn" onClick={() => void downloadServerCopy()}>Download everything we hold</button>
        </div>
        {!ghost && !Import && <div className="export-row">
          <button type="button" className="secondary-btn" onClick={() => void openImport()}>Import posts…</button>
        </div>}
        {Import && <Import onImported={() => setImports((n) => n + 1)} />}
        {problem && !confirming && <p className="form-error" role="alert">{problem}</p>}

        {!ghost && <>
        <button type="button" className="secondary-btn sign-out-btn" onClick={onSignOut}>Sign out</button>

        <h2 className="section-title">Delete your account</h2>
        {!confirming ? (
          <button type="button" className="secondary-btn danger-text" onClick={() => { setConfirming(true); setTyped(""); setProblem(null) }}>Delete my account…</button>
        ) : (
          <form className="delete-panel" onSubmit={(e) => { e.preventDefault(); if (typed.trim().toLowerCase() === email) void deleteAccount() }}>
            <p className="account-note">This erases your account, every post and note, your blog and its address, and your settings, here and on the server. Published posts disappear from the web. It can't be undone. Download your data first if you want a copy.</p>
            <label className="field">
              <span>Type {email} to confirm</span>
              <input type="email" autoComplete="off" autoCapitalize="none" value={typed} onChange={(e) => setTyped(e.target.value)} />
            </label>
            {problem && <p className="form-error" role="alert">{problem}</p>}
            <div className="export-row">
              <button type="button" className="secondary-btn" onClick={() => setConfirming(false)} disabled={deleting}>Cancel</button>
              <button type="submit" className="primary-btn danger-btn" disabled={deleting || typed.trim().toLowerCase() !== email}>{deleting ? "Deleting…" : "Delete everything"}</button>
            </div>
          </form>
        )}

        </>}

        <p className="legal-note"><a href="/terms">Terms</a> · <a href="/privacy">Privacy</a></p>
      </main>
    </div>
  )
}
