import {
  ACCESS_TOKEN_PREFIX, AlreadyMember, GHOST_MINUTES, DEFAULT_SETTINGS, INVITE_DAYS, InvalidCredentials, InvalidSignInLink, MAX_ACCESS_TOKENS, MAX_PASSKEYS, PASSKEY_CHALLENGE_MINUTES, PasskeyRefused, PasswordNeeded, RateLimited, SIGN_IN_LINK_MINUTES, TooManyAccessTokens,
  type AccessToken, type AuditEntry, type Invite, type NewAccessToken, type Passkey, type Settings, type User
} from "@pocketpress/schema"
import { Context, Effect, Layer, Option } from "effect"
import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto"
import { promisify } from "node:util"
import { makeConnectionsMemory, type ConnectionsShape } from "./Connections.ts"
import { blockedFor, Busy, Gate, record, SlidingWindow, type Rule } from "./limits.ts"

const scryptAsync = promisify(scrypt) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>
const KEY_LENGTH = 32

/**
 * scrypt runs on Node's small thread pool (4 threads), which also reads files and resolves names.
 * Two at a time, and a bounded line behind them: past that the caller is told the server is busy
 * instead of every other request waiting behind a flood of password attempts.
 */
export const HASH_SLOTS = 2
export const HASH_QUEUE = 48
const hashGate = new Gate(HASH_SLOTS, HASH_QUEUE)

/** "salt:key", both base64url. scrypt is deliberately slow, so a stolen store can't be guessed at cheaply. */
export const hashPassword = (password: string): Promise<string> =>
  hashGate.run(async () => {
    const salt = randomBytes(16)
    return `${salt.toString("base64url")}:${(await scryptAsync(password.normalize("NFKC"), salt, KEY_LENGTH)).toString("base64url")}`
  })
export const checkPassword = (password: string, stored: string): Promise<boolean> =>
  hashGate.run(async () => {
    const [salt, key] = stored.split(":")
    if (!salt || !key) return false
    const expected = Buffer.from(key, "base64url")
    const actual = await scryptAsync(password.normalize("NFKC"), Buffer.from(salt, "base64url"), expected.length)
    return timingSafeEqual(actual, expected)
  })
/** Run a password hash or check; "the server is busy" becomes a friendly, retryable rate limit. */
export const hashing = <A>(job: () => Promise<A>): Effect.Effect<A, RateLimited> =>
  Effect.tryPromise({ try: job, catch: (e) => e }).pipe(
    Effect.catch((e) => (e instanceof Busy || (e as { cause?: unknown }).cause instanceof Busy ? Effect.fail(new RateLimited({ retryAfterSeconds: 5 })) : Effect.die(e)))
  ) as Effect.Effect<A, RateLimited>
/** Checked against when the email has no password, so "no such account" costs the same time as "wrong password". */
/** What a link that sets a password asks for before it signs anyone in. */
export const BUSY = "A lot of people are signing in right now. Try again in a few seconds."
export const PASSWORD_NEEDED = "This link also sets your password. Type the password you chose to finish."

export const DUMMY_HASH = await hashPassword("not-a-real-password")

const MINUTE = 60_000
const SESSION_DAYS = 30
export const SESSION_MAX_AGE_SECONDS = SESSION_DAYS * 24 * 60 * 60

/**
 * What a stranger may do per window. Sign-in links: `perEmail` from one address for one email, `perEmailAll`
 * for one email from anywhere (so a stranger can't use up an honest person's link requests, and nobody
 * can fill an inbox), `perIp` from one address, `total` as a ceiling on the whole server that only an
 * attack from many addresses reaches. Password failures are counted the same three ways.
 * Rate-limit state is memory-only and bounded: a restart clears it, a flood of keys can't grow it.
 */
export const RATE_LIMITS = {
  windowMs: 15 * MINUTE, perEmail: 5, perEmailAll: 15, perIp: 20, total: 3000,
  passwordFailures: 10, passwordFailuresPerEmail: 100, passwordFailuresPerIp: 40
}
/** At most this many live sessions per account; the oldest end first (devices a person has signed out of long ago). */
export const MAX_SESSIONS_PER_USER = 50
/** How often expired links and sessions are swept from memory (the database does it on a timer). */
export const SWEEP_EVERY_MS = 60_000

export const makeGuard = () => {
  const links = new SlidingWindow(RATE_LIMITS.windowMs)
  const failures = new SlidingWindow(RATE_LIMITS.windowMs)
  return {
    linkRules: (email: string, client: string): ReadonlyArray<Rule> => [
      { limiter: links, key: `ei|${email}|${client}`, max: RATE_LIMITS.perEmail },
      { limiter: links, key: `e|${email}`, max: RATE_LIMITS.perEmailAll },
      { limiter: links, key: `i|${client}`, max: RATE_LIMITS.perIp },
      { limiter: links, key: "all", max: RATE_LIMITS.total }
    ],
    failureRules: (email: string, client: string): ReadonlyArray<Rule> => [
      { limiter: failures, key: `ei|${email}|${client}`, max: RATE_LIMITS.passwordFailures },
      { limiter: failures, key: `e|${email}`, max: RATE_LIMITS.passwordFailuresPerEmail },
      { limiter: failures, key: `i|${client}`, max: RATE_LIMITS.passwordFailuresPerIp }
    ],
    /** For tests: how many keys are held. */
    size: () => links.size + failures.size
  }
}
export type Guard = ReturnType<typeof makeGuard>
export const rateLimited = (rules: ReadonlyArray<Rule>, now: number) => {
  const wait = blockedFor(rules, now)
  return wait === undefined ? undefined : new RateLimited({ retryAfterSeconds: Math.max(1, wait) })
}
/** Give back the attempt: a request turned away because the server was busy shouldn't count against anyone's allowance. */
export const forget = (rules: ReadonlyArray<Rule>) => { for (const r of rules) r.limiter.remove(r.key) }
export { record }

/** A passkey as the server keeps it: a public key, so a leaked store signs nobody in. */
export interface StoredPasskey {
  readonly credentialId: string
  readonly publicKey: string
  readonly signCount: number
}
export const TOO_MANY_PASSKEYS = `You can have up to ${MAX_PASSKEYS} passkeys. Remove one first.`
export const PASSKEY_EXISTS = "That passkey is already in use here."
/** Authenticators that count their uses must count up: a counter that stands still or goes back means a copied key. Synced passkeys always say 0. */
export const countsUp = (before: number, now: number) => now > before || (now === 0 && before === 0)

export interface AccountsShape {
  /**
   * Make a one-time sign-in token for this email. The caller decides how the link travels.
   * With a password, using the link also sets it as the account's password: the emailed link is
   * what proves the email is theirs, so this both creates accounts and resets passwords.
   */
  readonly createSignInToken: (email: string, password?: string, client?: string) => Effect.Effect<string, RateLimited>
  /** Email and password. Failures are counted per email, so a password can't be guessed at speed. */
  readonly signInWithPassword: (email: string, password: string, client?: string) => Effect.Effect<{ user: User; session: string }, InvalidCredentials | RateLimited>
  readonly userExists: (email: string) => Effect.Effect<boolean>
  /** Invite an email address (or renew its unused invite: `isNew` is then false). They need no account yet. */
  readonly createInvite: (by: User, email: string) => Effect.Effect<Invite & { readonly isNew: boolean }, AlreadyMember>
  /** Every invite, newest first: pending, used and lapsed. */
  readonly listInvites: Effect.Effect<ReadonlyArray<Invite>>
  /** Also cancels sign-in links already sent to that address, unless it already has an account. */
  readonly revokeInvite: (inviteId: string) => Effect.Effect<void>
  /** An unused, unexpired invite for this email. */
  readonly hasOpenInvite: (email: string) => Effect.Effect<boolean>
  readonly settings: (user: User) => Effect.Effect<Settings>
  readonly updateSettings: (user: User, settings: Settings) => Effect.Effect<Settings>
  /** Use a sign-in token: creates the user on first sign-in, and a session. `passwordChanged`: it set a password on an account that already existed. */
  readonly signIn: (token: string, password?: string) => Effect.Effect<{ user: User; session: string; passwordChanged: boolean }, InvalidSignInLink | PasswordNeeded>
  /** Sign in someone a trusted provider has verified the email of (Google, Apple): same account as by link. */
  readonly signInVerified: (email: string) => Effect.Effect<{ user: User; session: string }>
  /** The user behind a session token, if the session is live. */
  readonly session: (session: string) => Effect.Effect<Option.Option<User>>
  readonly endSession: (session: string) => Effect.Effect<void>
  readonly createAccessToken: (user: User, name: string) => Effect.Effect<NewAccessToken, TooManyAccessTokens>
  readonly listAccessTokens: (user: User) => Effect.Effect<ReadonlyArray<AccessToken>>
  /** Revoking a token that isn't the user's (or doesn't exist) is a no-op. */
  readonly revokeAccessToken: (user: User, tokenId: string) => Effect.Effect<void>
  /** A fresh challenge for adding a passkey to this account, or (no user) for signing in with one. */
  readonly createPasskeyChallenge: (user?: User) => Effect.Effect<string>
  /** Use up a challenge: true once, in time, and only for what (and whom) it was made for. */
  readonly takePasskeyChallenge: (challenge: string, user?: User) => Effect.Effect<boolean>
  readonly addPasskey: (user: User, passkey: StoredPasskey & { readonly name: string }) => Effect.Effect<Passkey, PasskeyRefused>
  /** Newest first. */
  readonly listPasskeys: (user: User) => Effect.Effect<ReadonlyArray<Passkey & { readonly credentialId: string }>>
  /** Removing a passkey that isn't the user's (or doesn't exist) is a no-op. */
  readonly removePasskey: (user: User, passkeyId: string) => Effect.Effect<void>
  readonly findPasskey: (credentialId: string) => Effect.Effect<Option.Option<StoredPasskey & { readonly user: User }>>
  /** A session for the passkey's owner, once the caller has checked the signature. None when it's gone or its counter went back. */
  readonly signInWithPasskey: (credentialId: string, signCount: number) => Effect.Effect<Option.Option<{ user: User; session: string }>>
  /** Erase the account: user, password, passkeys, settings, sessions, access tokens, connected assistants, sign-in links and invitations for the address. */
  readonly deleteAccount: (user: User) => Effect.Effect<void>
  /** Someone's account by email, if they have one. */
  readonly findUser: (email: string) => Effect.Effect<Option.Option<User>>
  /** Accounts whose email contains the text, newest first (all of them for empty text), up to `limit`. */
  readonly listUsers: (query: string, limit: number) => Effect.Effect<ReadonlyArray<User>>
  /** A read-only session for `target`, marked as `by`'s: god mode. It lasts GHOST_MINUTES at most. */
  readonly startGhost: (by: User, target: User) => Effect.Effect<{ session: string; user: User }>
  /** End a ghost session and sign its owner back in as themselves. None when this session isn't a ghost one. */
  readonly exitGhost: (session: string) => Effect.Effect<Option.Option<{ user: User; session: string }>>
  readonly recordAudit: (entry: Omit<AuditEntry, "at">) => Effect.Effect<void>
  /** Newest first. */
  readonly listAudit: (limit: number) => Effect.Effect<ReadonlyArray<AuditEntry>>
  /** The user behind an access token; records its use. */
  readonly accessTokenUser: (token: string) => Effect.Effect<Option.Option<User>>
  /** Assistants that connected through OAuth. They end with the account, and rest while AI is off, like access tokens. */
  readonly connections: ConnectionsShape
}

/** Tokens are stored hashed, so a leaked store (or log of it) can't be replayed. */
const hash = (token: string) => createHash("sha256").update(token).digest("base64url")
const newToken = () => randomBytes(32).toString("base64url")
export const normalizeEmail = (email: string) => email.trim().toLowerCase()

/**
 * Users, sign-in links and sessions. Same storage story as posts: in memory until Postgres,
 * so a restart signs everyone out (the writer keeps their device copies and re-syncs after).
 */
export class Accounts extends Context.Service<Accounts, AccountsShape>()("pocketpress/Accounts") {
  static readonly layerMemory = Layer.sync(Accounts, () => {
    const usersByEmail = new Map<string, User>()
    const links = new Map<string, { email: string; expiresAt: number; passwordHash?: string }>()
    const passwords = new Map<string, string>()
    const settingsByUser = new Map<string, Settings>()
    const invites = new Map<string, Invite>()
    const open = (i: Invite, now: number) => i.usedAt === undefined && Date.parse(i.expiresAt) > now
    const guard = makeGuard()
    const sessions = new Map<string, { user: User; expiresAt: number; ghostBy?: User }>()
    const audit: Array<AuditEntry> = []
    /** hash -> token; tokenId is public, the hash is the lookup key. */
    const accessTokens = new Map<string, { -readonly [K in keyof AccessToken]: AccessToken[K] } & { userId: string; user: User }>()
    /** credential id -> passkey. */
    const passkeys = new Map<string, StoredPasskey & { readonly user: User; readonly passkey: Passkey }>()
    const challenges = new Map<string, { userId: string | undefined; expiresAt: number }>()
    const connections = makeConnectionsMemory((userId) => settingsByUser.get(userId)?.ai !== false)
    const publicToken = ({ tokenId, name, createdAt, lastUsedAt }: AccessToken): AccessToken =>
      lastUsedAt ? { tokenId, name, createdAt, lastUsedAt } : { tokenId, name, createdAt }

    // Expired links and sessions are dropped at most once a minute, so a flood of requests doesn't each rescan the maps.
    let lastSweep = 0
    const sweep = (now: number) => {
      if (now - lastSweep < SWEEP_EVERY_MS && now >= lastSweep) return
      lastSweep = now
      for (const [k, v] of links) if (v.expiresAt <= now) links.delete(k)
      for (const [k, v] of sessions) if (v.expiresAt <= now) sessions.delete(k)
      for (const [k, v] of challenges) if (v.expiresAt <= now) challenges.delete(k)
    }

    /** The user for this email (made on first sign-in) and a new session for them. */
    const startSession = (email: string, now: number) => {
      let user = usersByEmail.get(email)
      if (!user) {
        user = { userId: `u_${newToken().slice(0, 16)}`, email, createdAt: new Date(now).toISOString() }
        usersByEmail.set(email, user)
        // Joining uses up the invitation.
        for (const [id, i] of invites) if (i.email === email && open(i, now)) invites.set(id, { ...i, usedAt: new Date(now).toISOString() })
      }
      const session = newToken()
      // Keep the newest sessions only: sign-ins in a loop can't pile up sessions for one account.
      const mine = [...sessions.entries()].filter(([, v]) => v.user.userId === user.userId)
      for (const [k] of mine.slice(0, Math.max(0, mine.length - MAX_SESSIONS_PER_USER + 1))) sessions.delete(k)
      sessions.set(hash(session), { user, expiresAt: now + SESSION_MAX_AGE_SECONDS * 1000 })
      return { user, session }
    }

    return Accounts.of({
      connections,
      createSignInToken: (rawEmail, password, client = "unknown") =>
        Effect.gen(function* () {
          const now = Date.now()
          sweep(now)
          const email = normalizeEmail(rawEmail)
          const rules = guard.linkRules(email, client)
          const limited = rateLimited(rules, now)
          if (limited) return yield* limited
          record(rules, now)
          // Hash only once the request is allowed: scrypt is the expensive part.
          const passwordHash = password === undefined ? undefined : yield* hashing(() => hashPassword(password)).pipe(Effect.tapError(() => Effect.sync(() => forget(rules))))
          const token = newToken()
          links.set(hash(token), { email, expiresAt: now + SIGN_IN_LINK_MINUTES * MINUTE, ...(passwordHash ? { passwordHash } : {}) })
          return token
        }),
      signInWithPassword: (rawEmail, password, client = "unknown") =>
        Effect.gen(function* () {
          const now = Date.now()
          sweep(now)
          const email = normalizeEmail(rawEmail)
          const rules = guard.failureRules(email, client)
          const limited = rateLimited(rules, now)
          if (limited) return yield* limited
          // Counted before the (slow) check, so parallel guesses can't all slip under the limit.
          record(rules, now)
          const stored = passwords.get(email)
          const ok = (yield* hashing(() => checkPassword(password, stored ?? DUMMY_HASH)).pipe(Effect.tapError(() => Effect.sync(() => forget(rules))))) && stored !== undefined
          if (!ok) return yield* new InvalidCredentials({ message: "Wrong email or password." })
          forget(rules)
          return startSession(email, now)
        }),
      userExists: (email) => Effect.sync(() => usersByEmail.has(normalizeEmail(email))),
      createInvite: (by, rawEmail) =>
        Effect.suspend(() => {
          const email = normalizeEmail(rawEmail)
          if (usersByEmail.has(email)) return Effect.fail(new AlreadyMember({ message: "They already have an account." }))
          const now = Date.now()
          const expiresAt = new Date(now + INVITE_DAYS * 24 * 60 * MINUTE).toISOString()
          // A lapsed, unused invite is renewed rather than left beside a new one.
          const existing = [...invites.values()].find((i) => i.email === email && i.usedAt === undefined)
          const invite: Invite = existing
            ? { ...existing, expiresAt }
            : { inviteId: `inv_${newToken().slice(0, 12)}`, email, createdAt: new Date(now).toISOString(), createdBy: by.email, expiresAt }
          invites.set(invite.inviteId, invite)
          return Effect.succeed({ ...invite, isNew: existing === undefined })
        }),
      listInvites: Effect.sync(() => [...invites.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt))),
      revokeInvite: (inviteId) =>
        Effect.sync(() => {
          const invite = invites.get(inviteId)
          invites.delete(inviteId)
          // A sign-in link already sent to someone with no account yet would otherwise still let them in.
          if (invite && !usersByEmail.has(invite.email)) for (const [k, l] of links) if (l.email === invite.email) links.delete(k)
        }),
      hasOpenInvite: (email) => Effect.sync(() => [...invites.values()].some((i) => i.email === normalizeEmail(email) && open(i, Date.now()))),
      settings: (user) => Effect.sync(() => settingsByUser.get(user.userId) ?? DEFAULT_SETTINGS),
      updateSettings: (user, settings) => Effect.sync(() => (settingsByUser.set(user.userId, settings), settings)),
      signIn: (token, password) =>
        Effect.gen(function* () {
          const now = Date.now()
          sweep(now)
          const key = hash(token)
          const link = links.get(key)
          if (!link || link.expiresAt <= now) {
            return yield* new InvalidSignInLink({ message: "This sign-in link has expired or was already used. Ask for a new one." })
          }
          const passwordChanged = link.passwordHash !== undefined && usersByEmail.has(link.email)
          if (link.passwordHash) {
            // The link stays usable until the right password is typed.
            const right = password === undefined ? false : yield* hashing(() => checkPassword(password, link.passwordHash!)).pipe(Effect.catchTag("RateLimited", () => Effect.fail(new PasswordNeeded({ message: BUSY }))))
            if (!right) {
              return yield* new PasswordNeeded({ message: password === undefined ? PASSWORD_NEEDED : "That isn't the password you chose. Try again." })
            }
            if (!links.delete(key)) {
              return yield* new InvalidSignInLink({ message: "This sign-in link has expired or was already used. Ask for a new one." })
            }
            passwords.set(link.email, link.passwordHash)
            // A new password ends every other session: whoever had the old one is out.
            const user = usersByEmail.get(link.email)
            if (user) {
              for (const [k, v] of sessions) if (v.user.userId === user.userId) sessions.delete(k)
              // Passkeys too: one added by someone who got in would otherwise let them straight back.
              for (const [k, p] of passkeys) if (p.user.userId === user.userId) passkeys.delete(k)
              for (const [k, c] of challenges) if (c.userId === user.userId) challenges.delete(k)
            }
          } else {
            links.delete(key)
          }
          return { ...startSession(link.email, now), passwordChanged }
        }),
      signInVerified: (rawEmail) =>
        Effect.sync(() => {
          const now = Date.now()
          sweep(now)
          return startSession(normalizeEmail(rawEmail), now)
        }),
      session: (session) =>
        Effect.sync(() => {
          const s = sessions.get(hash(session))
          if (!s || s.expiresAt <= Date.now()) return Option.none()
          if (s.ghostBy && !usersByEmail.has(s.ghostBy.email)) return Option.none()
          return Option.some(s.ghostBy ? { ...s.user, ghost: { by: s.ghostBy.email, readOnly: true, expiresAt: new Date(s.expiresAt).toISOString() } } : s.user)
        }),
      findUser: (email) => Effect.sync(() => Option.fromNullishOr(usersByEmail.get(normalizeEmail(email)))),
      listUsers: (query, limit) =>
        Effect.sync(() => {
          const q = query.trim().toLowerCase()
          return [...usersByEmail.values()].filter((u) => q === "" || u.email.includes(q)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit)
        }),
      startGhost: (by, target) =>
        Effect.sync(() => {
          const session = newToken()
          const expiresAt = Date.now() + GHOST_MINUTES * MINUTE
          sessions.set(hash(session), { user: target, expiresAt, ghostBy: by })
          return { session, user: { ...target, ghost: { by: by.email, readOnly: true, expiresAt: new Date(expiresAt).toISOString() } } }
        }),
      exitGhost: (session) =>
        Effect.sync(() => {
          const s = sessions.get(hash(session))
          if (!s?.ghostBy) return Option.none()
          sessions.delete(hash(session))
          // Back to the owner, only if their account still exists.
          const owner = usersByEmail.get(s.ghostBy.email)
          return owner ? Option.some(startSession(owner.email, Date.now())) : Option.none()
        }),
      recordAudit: (entry) =>
        Effect.sync(() => {
          audit.push({ at: new Date().toISOString(), ...entry })
          if (audit.length > 10_000) audit.splice(0, audit.length - 10_000)
        }),
      listAudit: (limit) => Effect.sync(() => audit.slice(-limit).reverse()),
      endSession: (session) => Effect.sync(() => void sessions.delete(hash(session))),
      createAccessToken: (user, name) =>
        Effect.suspend(() => {
          const mine = [...accessTokens.values()].filter((t) => t.userId === user.userId)
          if (mine.length >= MAX_ACCESS_TOKENS) return Effect.fail(new TooManyAccessTokens({ max: MAX_ACCESS_TOKENS }))
          const token = ACCESS_TOKEN_PREFIX + newToken()
          const entry = { tokenId: `tok_${newToken().slice(0, 12)}`, name: name.trim(), createdAt: new Date().toISOString(), userId: user.userId, user }
          accessTokens.set(hash(token), entry)
          return Effect.succeed({ ...publicToken(entry), token })
        }),
      listAccessTokens: (user) =>
        Effect.sync(() =>
          [...accessTokens.values()].filter((t) => t.userId === user.userId).map(publicToken).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        ),
      revokeAccessToken: (user, tokenId) =>
        Effect.sync(() => {
          for (const [k, t] of accessTokens) if (t.tokenId === tokenId && t.userId === user.userId) accessTokens.delete(k)
        }),
      createPasskeyChallenge: (user) =>
        Effect.sync(() => {
          const now = Date.now()
          sweep(now)
          const challenge = newToken()
          challenges.set(hash(challenge), { userId: user?.userId, expiresAt: now + PASSKEY_CHALLENGE_MINUTES * MINUTE })
          return challenge
        }),
      takePasskeyChallenge: (challenge, user) =>
        Effect.sync(() => {
          const c = challenges.get(hash(challenge))
          challenges.delete(hash(challenge))
          return c !== undefined && c.expiresAt > Date.now() && c.userId === user?.userId
        }),
      addPasskey: (user, { name, ...stored }) =>
        Effect.suspend(() => {
          if (passkeys.has(stored.credentialId)) return Effect.fail(new PasskeyRefused({ message: PASSKEY_EXISTS }))
          if ([...passkeys.values()].filter((p) => p.user.userId === user.userId).length >= MAX_PASSKEYS) return Effect.fail(new PasskeyRefused({ message: TOO_MANY_PASSKEYS }))
          const passkey: Passkey = { passkeyId: `pk_${newToken().slice(0, 12)}`, name: name.trim(), createdAt: new Date().toISOString() }
          passkeys.set(stored.credentialId, { ...stored, user, passkey })
          return Effect.succeed(passkey)
        }),
      listPasskeys: (user) =>
        Effect.sync(() =>
          [...passkeys.values()].filter((p) => p.user.userId === user.userId).map((p) => ({ ...p.passkey, credentialId: p.credentialId }))
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        ),
      removePasskey: (user, passkeyId) =>
        Effect.sync(() => {
          for (const [k, p] of passkeys) if (p.passkey.passkeyId === passkeyId && p.user.userId === user.userId) passkeys.delete(k)
        }),
      findPasskey: (credentialId) =>
        Effect.sync(() => {
          const p = passkeys.get(credentialId)
          return p ? Option.some({ credentialId, publicKey: p.publicKey, signCount: p.signCount, user: p.user }) : Option.none()
        }),
      signInWithPasskey: (credentialId, signCount) =>
        Effect.sync(() => {
          const now = Date.now()
          sweep(now)
          const p = passkeys.get(credentialId)
          if (!p || !countsUp(p.signCount, signCount)) return Option.none()
          passkeys.set(credentialId, { ...p, signCount, passkey: { ...p.passkey, lastUsedAt: new Date(now).toISOString() } })
          return Option.some(startSession(p.user.email, now))
        }),
      deleteAccount: (user) =>
        Effect.sync(() => {
          usersByEmail.delete(user.email)
          passwords.delete(user.email)
          settingsByUser.delete(user.userId)
          for (const [k, v] of sessions) if (v.user.userId === user.userId || v.ghostBy?.userId === user.userId) sessions.delete(k)
          for (const [k, t] of accessTokens) if (t.userId === user.userId) accessTokens.delete(k)
          connections.forget(user.userId)
          for (const [k, p] of passkeys) if (p.user.userId === user.userId) passkeys.delete(k)
          for (const [k, c] of challenges) if (c.userId === user.userId) challenges.delete(k)
          for (const [k, l] of links) if (l.email === user.email) links.delete(k)
          for (const [k, i] of invites) if (i.email === user.email) invites.delete(k)
        }),
      accessTokenUser: (token) =>
        Effect.sync(() => {
          if (!token.startsWith(ACCESS_TOKEN_PREFIX)) return Option.none()
          const t = accessTokens.get(hash(token))
          // Assistants switched off in settings: the token stays, but doesn't work until they're back on.
          if (!t || settingsByUser.get(t.userId)?.ai === false) return Option.none()
          t.lastUsedAt = new Date().toISOString()
          return Option.some(t.user)
        })
    })
  })
}
