import { lsGet, lsRemove, lsSet } from "./safeStorage.ts"
import type { User } from "@pocketpress/schema"
import { type ComponentType, Suspense, use, useEffect, useState } from "react"
import { useConfirm } from "./Confirm.tsx"
import { api, AuthProblem, PasswordNeededProblem, SIGNED_OUT_EVENT } from "./api.ts"
import { PostsList } from "./PostsList.tsx"
import { useRoute } from "./route.ts"
import { registerScreen } from "./transition.ts"
import { GhostBanner } from "./GhostBanner.tsx"
import { flushUndos, ToastHost } from "./Toast.tsx"
import { AccountProvider } from "./account.tsx"
import { LocalStore } from "./local/store.ts"
import { ErrorBoundary } from "./ErrorBoundary.tsx"
import { LoadingShell } from "./LoadingShell.tsx"

type Auth =
  | { state: "loading" }
  | { state: "signedOut"; notice?: string; passwordLink?: string }
  | { state: "signedIn"; user: User }

/** Last signed-in user, so the app opens offline. The session itself is an httpOnly cookie. */
const ME = "pp.me"
const cachedMe = (): User | null => {
  try {
    return JSON.parse(lsGet(ME) ?? "null") as User | null
  } catch {
    return null
  }
}

/**
 * Read and remove `?signin=<token>` from the address bar, so it isn't bookmarked or reused.
 * `&password=1` marks a link that also sets a password: it needs that password typed first.
 */
const takeSignInToken = (): { token: string; setsPassword: boolean } | null => {
  const url = new URL(window.location.href)
  const token = url.searchParams.get("signin")
  const setsPassword = url.searchParams.get("password") === "1"
  if (token) {
    url.searchParams.delete("signin")
    url.searchParams.delete("password")
    history.replaceState(null, "", url)
  }
  return token ? { token, setsPassword } : null
}

const SIGN_IN_ERRORS: Record<string, string> = {
  cancelled: "Sign-in was cancelled.",
  not_allowed: "Sorry, we couldn't sign you in.",
  not_invited: "PocketPress is by invitation right now. Ask for an invite, then sign in with the email you were invited at.",
  unverified_email: "That account's email isn't verified, so it can't be used. Verify it with the provider, or sign in with an emailed link.",
  failed: "Couldn't sign in with that account. Try again, or use an emailed link."
}

/** Google/Apple sign-in sends people back with `?signin_error=…` when it didn't work. */
const takeSignInError = (): string | undefined => {
  const url = new URL(window.location.href)
  const code = url.searchParams.get("signin_error")
  if (code === null) return undefined
  url.searchParams.delete("signin_error")
  history.replaceState(null, "", url)
  return SIGN_IN_ERRORS[code] ?? SIGN_IN_ERRORS.failed
}

/**
 * An assistant wants to connect but nobody was signed in: the server sent them here with
 * `?connect=<its request>`. Keep it until they are (the sign-in link may open another tab), for half an hour.
 */
const CONNECT = "pp.connect"
const takeConnect = (): boolean => {
  const url = new URL(window.location.href)
  const query = url.searchParams.get("connect")
  if (query === null) return false
  lsSet(CONNECT, JSON.stringify([Date.now(), query]))
  url.searchParams.delete("connect")
  history.replaceState(null, "", url)
  return true
}
/** Signed in now: on to the server's consent page, once. Always that page, whatever was kept. */
const resumeConnect = () => {
  try {
    const [at, query] = JSON.parse(lsGet(CONNECT) ?? "[0]") as [number, string]
    lsRemove(CONNECT)
    if (Date.now() - at < 30 * 60_000) window.location.replace(`/oauth/authorize?${query}`)
  } catch {}
}

const start = async (): Promise<Auth> => {
  const connecting = takeConnect()
  const link = takeSignInToken()
  const token = link?.token
  let notice: string | undefined = takeSignInError() ?? (connecting ? "Sign in to connect the app." : undefined)
  if (link?.setsPassword) return { state: "signedOut", passwordLink: link.token }
  try {
    if (token) {
      try {
        const user = await api.verify(token)
        resumeConnect()
        return { state: "signedIn", user }
      } catch (err) {
        // A link that sets a password: ask for it (the sign-in screen finishes the job).
        if (err instanceof PasswordNeededProblem) return { state: "signedOut", notice: err.message, passwordLink: token }
        if (!(err instanceof AuthProblem)) throw err
        // A stale link: say so, but an existing session still counts.
        notice = err.message
      }
    }
    const user = await api.me()
    if (user) resumeConnect()
    return user ? { state: "signedIn", user } : notice === undefined ? { state: "signedOut" } : { state: "signedOut", notice }
  } catch {
    // Offline: carry on as whoever was signed in last; sync resumes when the server is back.
    const me = cachedMe()
    return me ? { state: "signedIn", user: me } : { state: "signedOut", notice: "Can't reach the server. Connect to sign in." }
  }
}

// Everything but the posts list loads on demand: the list is what opens first, and the other
// screens (the editor is the heavy one) are fetched while the writer looks at it.
/**
 * A screen that loads on demand. Once its file has arrived it renders straight away, with no
 * "loading" pass in between (React.lazy would still suspend for a tick).
 */
const onDemand = <P extends object>(importScreen: () => Promise<ComponentType<P>>) => {
  let loaded: ComponentType<P> | null = null
  let pending: Promise<ComponentType<P>> | null = null
  // A failed load (offline, or the file is gone after an update) isn't kept: the next try asks again.
  const load = () => (pending ??= importScreen().then((c) => (loaded = c), (e) => { pending = null; throw e }))
  const Screen = (props: P) => {
    const C = loaded ?? use(load())
    return <C {...props} />
  }
  return { Screen, load }
}
const editor = onDemand(() => import("./EditorScreen.tsx").then((m) => m.EditorScreen))
const screen = <P extends object>(pick: (m: typeof import("./screens.ts")) => ComponentType<P>) =>
  onDemand(() => import("./screens.ts").then(pick))
const assistants = screen((m) => m.Assistants)
const blog = screen((m) => m.BlogScreen)
const readers = screen((m) => m.ReadersScreen)
const account = screen((m) => m.AccountScreen)
const settings = screen((m) => m.SettingsScreen)
const invites = screen((m) => m.InvitesScreen)
const users = screen((m) => m.UsersScreen)
const reports = screen((m) => m.ReportsScreen)
const inbox = screen((m) => m.Inbox)
const capture = screen((m) => m.Capture)
/** Someone signed in on this phone rarely sees it, so it isn't part of the start either. */
const signIn = onDemand(() => import("./SignIn.tsx").then((m) => m.SignIn))
registerScreen("post", editor.load)
registerScreen("assistants", assistants.load)
registerScreen("blog", blog.load)
registerScreen("readers", readers.load)
registerScreen("account", account.load)
registerScreen("settings", settings.load)
registerScreen("invites", invites.load)
registerScreen("users", users.load)
registerScreen("reports", reports.load)
registerScreen("inbox", inbox.load)
registerScreen("capture", capture.load)
const EditorScreen = editor.Screen
const Assistants = assistants.Screen
const BlogScreen = blog.Screen
const ReadersScreen = readers.Screen
const AccountScreen = account.Screen
const SettingsScreen = settings.Screen
const InvitesScreen = invites.Screen
const UsersScreen = users.Screen
const ReportsScreen = reports.Screen
const Inbox = inbox.Screen
const Capture = capture.Screen
const SignIn = signIn.Screen

/** Fetch the other screens once the list is up and the phone is idle (and cache them for offline). */
const prefetchScreens = () => {
  const go = () => void Promise.all([editor, assistants, blog, readers, account, settings, invites, reports, users, inbox, capture, signIn].map((x) => x.load().catch(() => {})))
  // Not right at launch: parsing the editor would compete with the first taps. A couple of seconds in,
  // when the phone is idle, is soon enough for anyone who opens a post.
  setTimeout(() => ("requestIdleCallback" in window ? window.requestIdleCallback(go, { timeout: 4000 }) : go()), 2000)
}

/**
 * Whether AI features show. The server holds the answer (it also decides whether assistants may
 * connect); this device remembers it so the app opens right, offline too. On by default.
 */
/** Only "off" is stored: on is the default, and nothing should be left behind for people who never touch it. */
const remember = (key: string, on: boolean) => (on ? lsRemove(key) : lsSet(key, "off"))

const useAiSetting = (email: string | null): [boolean, (on: boolean) => void] => {
  const key = email ? `pp.${email}.ai` : null
  const [ai, setAiState] = useState(true)
  useEffect(() => {
    if (!key) return
    setAiState(lsGet(key) !== "off")
    let live = true
    api.getSettings().then((s) => {
      if (!live) return
      remember(key, s.ai)
      setAiState(s.ai)
    }, () => {})
    return () => { live = false }
  }, [key])
  return [ai, (on) => {
    if (key) remember(key, on)
    setAiState(on)
  }]
}

export const App = () => {
  // Local first: someone who was signed in on this phone sees their drafts at once. The server
  // confirms the session in the background; if it's gone, the sign-in screen replaces the list.
  const [auth, setAuth] = useState<Auth>(() => {
    const me = new URL(window.location.href).searchParams.has("signin") ? null : cachedMe()
    return me ? { state: "signedIn", user: me } : { state: "loading" }
  })
  const [route, navigate] = useRoute()
  const email = auth.state === "signedIn" ? auth.user.email : null
  const [ai, setAi] = useAiSetting(email)
  const [ask, confirmSheet] = useConfirm()

  useEffect(() => {
    // Nobody signed in here: fetch the sign-in screen alongside the server's answer.
    if (!cachedMe()) void signIn.load().catch(() => {})
    prefetchScreens()
    void start().then((a) => {
      // A god-mode view is never remembered as "who was signed in here".
      if (a.state === "signedIn" && a.user.ghost) { /* keep the owner's own cached identity out of it */ }
      else if (a.state === "signedIn") lsSet(ME, JSON.stringify(a.user))
      else lsRemove(ME)
      setAuth(a)
    })
    const onSignedOut = () => {
      // Keep this device's drafts: signing back in as the same email picks them up again.
      lsRemove(ME)
      setAuth({ state: "signedOut", notice: "You've been signed out. Sign in again to keep syncing; your drafts are still on this device." })
    }
    window.addEventListener(SIGNED_OUT_EVENT, onSignedOut)
    return () => window.removeEventListener(SIGNED_OUT_EVENT, onSignedOut)
  }, [])

  if (auth.state === "loading") return <LoadingShell />
  if (auth.state === "signedOut") {
    return (
      <Suspense fallback={<LoadingShell />}>
        <SignIn notice={auth.notice} passwordLink={auth.passwordLink} />
      </Suspense>
    )
  }

  const { user } = auth

  const signOut = async () => {
    if (!(await ask({ title: "Sign out?", message: "Your drafts and inbox will be removed from this device. Anything that hasn't synced yet will be lost.", action: "Sign out" }))) return
    await leave(true)
  }
  /** Leave this device: forget the session (unless the account is already gone) and delete the local copy. */
  const leave = async (endSession: boolean) => {
    await flushUndos()
    if (endSession) await api.signOut().catch(() => {})
    lsRemove(ME)
    navigate({ kind: "list" })
    // Unmount first so the store closes, then delete it.
    setAuth({ state: "signedOut" })
    await LocalStore.destroy(user.email).catch(() => {})
    for (const key of (() => { try { return Object.keys(localStorage) } catch { return [] } })()) if (key.startsWith(`pp.${user.email}.`)) lsRemove(key)
  }

  const toList = () => navigate({ kind: "list" })
  const toInbox = () => navigate({ kind: "inbox" })
  return (
    <AccountProvider key={`${user.ghost ? "ghost~" : ""}${user.email}`} email={user.email} ghost={user.ghost !== undefined}>
      {user.ghost && <GhostBanner email={user.email} by={user.ghost.by} expiresAt={user.ghost.expiresAt} />}
      <ErrorBoundary resetKey={JSON.stringify(route)} onBack={toList}>
      <Suspense fallback={<div className="app" />}>
      {route.kind === "post" ? (
        <EditorScreen ai={ai} key={route.postId} postId={route.postId} onBack={toList} />
      ) : route.kind === "settings" || (route.kind === "assistants" && !ai) ? (
        <SettingsScreen ai={ai} onAi={setAi} onBack={toList} />
      ) : route.kind === "invites" ? (
        <InvitesScreen onBack={() => navigate({ kind: "account" })} />
      ) : route.kind === "users" ? (
        <UsersScreen onBack={() => navigate({ kind: "account" })} />
      ) : route.kind === "reports" ? (
        <ReportsScreen onBack={() => navigate({ kind: "account" })} />
      ) : route.kind === "assistants" ? (
        <Assistants onBack={toList} />
      ) : route.kind === "blog" ? (
        <BlogScreen onBack={toList} onReaders={() => navigate({ kind: "readers" })} />
      ) : route.kind === "readers" ? (
        <ReadersScreen onBack={() => navigate({ kind: "blog" })} />
      ) : route.kind === "account" ? (
        <AccountScreen memberSinceIso={user.createdAt} ai={ai} onBack={toList}
          onSettings={() => navigate({ kind: "settings" })}
          onInvites={() => navigate({ kind: "invites" })}
          onReports={() => navigate({ kind: "reports" })}
          onUsers={() => navigate({ kind: "users" })}
          onDeleted={() => void leave(false)}
          onBlog={() => navigate({ kind: "blog" })}
          onAssistants={() => navigate({ kind: "assistants" })}
          onInbox={toInbox}
          onSignOut={() => void signOut()} />
      ) : route.kind === "inbox" ? (
        <Inbox onBack={toList}
          onCapture={() => navigate({ kind: "capture" })}
          onEdit={(fragmentId) => navigate({ kind: "capture", fragmentId })}
          onOpenPost={(postId) => navigate({ kind: "post", postId })} />
      ) : route.kind === "capture" ? (
        // Not keyed by fragment: the URL follows the fragment once it's saved, without a remount.
        <Capture fragmentId={route.fragmentId} shared={route.shared}
          onDone={toInbox}
          onSaved={(fragmentId) => navigate({ kind: "capture", fragmentId }, { replace: true })}
          onNew={() => navigate({ kind: "capture" }, { replace: true })} />
      ) : (
        <PostsList email={user.email} ai={ai}
          onOpen={(postId) => navigate({ kind: "post", postId })}
          onInbox={toInbox}
          onAssistants={() => navigate({ kind: "assistants" })}
          onBlog={() => navigate({ kind: "blog" })}
          onAccount={() => navigate({ kind: "account" })}
          onSignOut={() => void signOut()} />
      )}
      </Suspense>
      </ErrorBoundary>
      {confirmSheet}
      <ToastHost routeKey={route.kind} />
    </AccountProvider>
  )
}
