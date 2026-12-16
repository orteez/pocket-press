import {
  ACCESS_TOKEN_PREFIX, AlreadyMember, GHOST_MINUTES, DEFAULT_SETTINGS, INVITE_DAYS, InvalidCredentials, InvalidSignInLink, MAX_ACCESS_TOKENS, PasswordNeeded, RateLimited, SIGN_IN_LINK_MINUTES, TooManyAccessTokens,
  type AccessToken, type AuditEntry, type Invite, type NewAccessToken, type Settings, type User
} from "@pocketpress/schema"
import { Context, Effect, Layer, Option } from "effect"
import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto"
import { promisify } from "node:util"

const scryptAsync = promisify(scrypt) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>
const KEY_LENGTH = 32

/** "salt:key", both base64url. scrypt is deliberately slow, so a stolen store can't be guessed at cheaply. */
export const hashPassword = async (password: string): Promise<string> => {
  const salt = randomBytes(16)
  return `${salt.toString("base64url")}:${(await scryptAsync(password.normalize("NFKC"), salt, KEY_LENGTH)).toString("base64url")}`
}
export const checkPassword = async (password: string, stored: string): Promise<boolean> => {
  const [salt, key] = stored.split(":")
  if (!salt || !key) return false
  const expected = Buffer.from(key, "base64url")
  const actual = await scryptAsync(password.normalize("NFKC"), Buffer.from(salt, "base64url"), expected.length)
  return timingSafeEqual(actual, expected)
}
/** Checked against when the email has no password, so "no such account" costs the same time as "wrong password". */
/** What a link that sets a password asks for before it signs anyone in. */
export const PASSWORD_NEEDED = "This link also sets your password. Type the password you chose to finish."

export const DUMMY_HASH = await hashPassword("not-a-real-password")

const MINUTE = 60_000
const SESSION_DAYS = 30
export const SESSION_MAX_AGE_SECONDS = SESSION_DAYS * 24 * 60 * 60

/** Sign-in link requests allowed per window: per email, and for the whole server. */
export const RATE_LIMITS = { windowMs: 15 * MINUTE, perEmail: 5, total: 200, passwordFailures: 10 }

export interface AccountsShape {
  /**
   * Make a one-time sign-in token for this email. The caller decides how the link travels.
   * With a password, using the link also sets it as the account's password: the emailed link is
   * what proves the email is theirs, so this both creates accounts and resets passwords.
   */
  readonly createSignInToken: (email: string, password?: string) => Effect.Effect<string, RateLimited>
  /** Email and password. Failures are counted per email, so a password can't be guessed at speed. */
  readonly signInWithPassword: (email: string, password: string) => Effect.Effect<{ user: User; session: string }, InvalidCredentials | RateLimited>
  readonly userExists: (email: string) => Effect.Effect<boolean>
  /** Invite an email address (or renew its open invite). They need no account yet. */
  readonly createInvite: (by: User, email: string) => Effect.Effect<Invite, AlreadyMember>
  /** Every invite, newest first: pending, used and lapsed. */
  readonly listInvites: Effect.Effect<ReadonlyArray<Invite>>
  /** Also cancels sign-in links already sent to that address, unless it already has an account. */
  readonly revokeInvite: (inviteId: string) => Effect.Effect<void>
  /** An unused, unexpired invite for this email. */
  readonly hasOpenInvite: (email: string) => Effect.Effect<boolean>
  readonly settings: (user: User) => Effect.Effect<Settings>
  readonly updateSettings: (user: User, settings: Settings) => Effect.Effect<Settings>
  /** Use a sign-in token: creates the user on first sign-in, and a session. */
  readonly signIn: (token: string, password?: string) => Effect.Effect<{ user: User; session: string }, InvalidSignInLink | PasswordNeeded>
  /** Sign in someone a trusted provider has verified the email of (Google, Apple): same account as by link. */
  readonly signInVerified: (email: string) => Effect.Effect<{ user: User; session: string }>
  /** The user behind a session token, if the session is live. */
  readonly session: (session: string) => Effect.Effect<Option.Option<User>>
  readonly endSession: (session: string) => Effect.Effect<void>
  readonly createAccessToken: (user: User, name: string) => Effect.Effect<NewAccessToken, TooManyAccessTokens>
  readonly listAccessTokens: (user: User) => Effect.Effect<ReadonlyArray<AccessToken>>
  /** Revoking a token that isn't the user's (or doesn't exist) is a no-op. */
  readonly revokeAccessToken: (user: User, tokenId: string) => Effect.Effect<void>
  /** Erase the account: user, password, settings, sessions, access tokens, sign-in links and invitations for the address. */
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
    const failures: Array<{ email: string; at: number }> = []
    const sessions = new Map<string, { user: User; expiresAt: number; ghostBy?: User }>()
    const audit: Array<AuditEntry> = []
    const requests: Array<{ email: string; at: number }> = []
    /** hash -> token; tokenId is public, the hash is the lookup key. */
    const accessTokens = new Map<string, { -readonly [K in keyof AccessToken]: AccessToken[K] } & { userId: string; user: User }>()
    const publicToken = ({ tokenId, name, createdAt, lastUsedAt }: AccessToken): AccessToken =>
      lastUsedAt ? { tokenId, name, createdAt, lastUsedAt } : { tokenId, name, createdAt }

    const sweep = (now: number) => {
      for (const [k, v] of links) if (v.expiresAt <= now) links.delete(k)
      for (const [k, v] of sessions) if (v.expiresAt <= now) sessions.delete(k)
      while (failures.length > 0 && failures[0]!.at <= now - RATE_LIMITS.windowMs) failures.shift()
      while (requests.length > 0 && requests[0]!.at <= now - RATE_LIMITS.windowMs) requests.shift()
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
      sessions.set(hash(session), { user, expiresAt: now + SESSION_MAX_AGE_SECONDS * 1000 })
      return { user, session }
    }

    return Accounts.of({
      createSignInToken: (rawEmail, password) =>
        Effect.gen(function* () {
          const now = Date.now()
          sweep(now)
          const email = normalizeEmail(rawEmail)
          const forEmail = requests.filter((r) => r.email === email)
          const limited = forEmail.length >= RATE_LIMITS.perEmail ? forEmail[0] : requests.length >= RATE_LIMITS.total ? requests[0] : undefined
          if (limited) return yield* new RateLimited({ retryAfterSeconds: Math.ceil((limited.at + RATE_LIMITS.windowMs - now) / 1000) })
          requests.push({ email, at: now })
          // Hash only once the request is allowed: scrypt is the expensive part.
          const passwordHash = password === undefined ? undefined : yield* Effect.promise(() => hashPassword(password))
          const token = newToken()
          links.set(hash(token), { email, expiresAt: now + SIGN_IN_LINK_MINUTES * MINUTE, ...(passwordHash ? { passwordHash } : {}) })
          return token
        }),
      signInWithPassword: (rawEmail, password) =>
        Effect.gen(function* () {
          const now = Date.now()
          sweep(now)
          const email = normalizeEmail(rawEmail)
          const recent = failures.filter((f) => f.email === email)
          if (recent.length >= RATE_LIMITS.passwordFailures) {
            return yield* new RateLimited({ retryAfterSeconds: Math.ceil((recent[0]!.at + RATE_LIMITS.windowMs - now) / 1000) })
          }
          // Counted before the (slow) check, so parallel guesses can't all slip under the limit.
          const attempt = { email, at: now }
          failures.push(attempt)
          const stored = passwords.get(email)
          const ok = (yield* Effect.promise(() => checkPassword(password, stored ?? DUMMY_HASH))) && stored !== undefined
          if (!ok) return yield* new InvalidCredentials({ message: "Wrong email or password." })
          const at = failures.indexOf(attempt)
          if (at >= 0) failures.splice(at, 1)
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
          return Effect.succeed(invite)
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
          if (!link) {
            return yield* new InvalidSignInLink({ message: "This sign-in link has expired or was already used. Ask for a new one." })
          }
          if (link.passwordHash) {
            // The link stays usable until the right password is typed.
            if (password === undefined || !(yield* Effect.promise(() => checkPassword(password, link.passwordHash!)))) {
              return yield* new PasswordNeeded({ message: password === undefined ? PASSWORD_NEEDED : "That isn't the password you chose. Try again." })
            }
            if (!links.delete(key)) {
              return yield* new InvalidSignInLink({ message: "This sign-in link has expired or was already used. Ask for a new one." })
            }
            passwords.set(link.email, link.passwordHash)
            // A new password ends every other session: whoever had the old one is out.
            const user = usersByEmail.get(link.email)
            if (user) for (const [k, v] of sessions) if (v.user.userId === user.userId) sessions.delete(k)
          } else {
            links.delete(key)
          }
          return startSession(link.email, now)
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
      recordAudit: (entry) => Effect.sync(() => void audit.push({ at: new Date().toISOString(), ...entry })),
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
      deleteAccount: (user) =>
        Effect.sync(() => {
          usersByEmail.delete(user.email)
          passwords.delete(user.email)
          settingsByUser.delete(user.userId)
          for (const [k, v] of sessions) if (v.user.userId === user.userId || v.ghostBy?.userId === user.userId) sessions.delete(k)
          for (const [k, t] of accessTokens) if (t.userId === user.userId) accessTokens.delete(k)
          for (const [k, l] of links) if (l.email === user.email) links.delete(k)
          for (const [k, i] of invites) if (i.email === user.email) invites.delete(k)
          for (let i = failures.length - 1; i >= 0; i--) if (failures[i]!.email === user.email) failures.splice(i, 1)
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
