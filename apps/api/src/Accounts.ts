import {
  ACCESS_TOKEN_PREFIX, InvalidSignInLink, MAX_ACCESS_TOKENS, RateLimited, SIGN_IN_LINK_MINUTES, TooManyAccessTokens,
  type AccessToken, type NewAccessToken, type User
} from "@pocketpress/schema"
import { Context, Effect, Layer, Option } from "effect"
import { createHash, randomBytes } from "node:crypto"

const MINUTE = 60_000
const SESSION_DAYS = 30
export const SESSION_MAX_AGE_SECONDS = SESSION_DAYS * 24 * 60 * 60

/** Sign-in link requests allowed per window: per email, and for the whole server. */
export const RATE_LIMITS = { windowMs: 15 * MINUTE, perEmail: 5, total: 200 }

export interface AccountsShape {
  /** Make a one-time sign-in token for this email. The caller decides how the link travels. */
  readonly createSignInToken: (email: string) => Effect.Effect<string, RateLimited>
  /** Use a sign-in token: creates the user on first sign-in, and a session. */
  readonly signIn: (token: string) => Effect.Effect<{ user: User; session: string }, InvalidSignInLink>
  /** Sign in someone a trusted provider has verified the email of (Google, Apple): same account as by link. */
  readonly signInVerified: (email: string) => Effect.Effect<{ user: User; session: string }>
  /** The user behind a session token, if the session is live. */
  readonly session: (session: string) => Effect.Effect<Option.Option<User>>
  readonly endSession: (session: string) => Effect.Effect<void>
  readonly createAccessToken: (user: User, name: string) => Effect.Effect<NewAccessToken, TooManyAccessTokens>
  readonly listAccessTokens: (user: User) => Effect.Effect<ReadonlyArray<AccessToken>>
  /** Revoking a token that isn't the user's (or doesn't exist) is a no-op. */
  readonly revokeAccessToken: (user: User, tokenId: string) => Effect.Effect<void>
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
    const links = new Map<string, { email: string; expiresAt: number }>()
    const sessions = new Map<string, { user: User; expiresAt: number }>()
    const requests: Array<{ email: string; at: number }> = []
    /** hash -> token; tokenId is public, the hash is the lookup key. */
    const accessTokens = new Map<string, { -readonly [K in keyof AccessToken]: AccessToken[K] } & { userId: string; user: User }>()
    const publicToken = ({ tokenId, name, createdAt, lastUsedAt }: AccessToken): AccessToken =>
      lastUsedAt ? { tokenId, name, createdAt, lastUsedAt } : { tokenId, name, createdAt }

    const sweep = (now: number) => {
      for (const [k, v] of links) if (v.expiresAt <= now) links.delete(k)
      for (const [k, v] of sessions) if (v.expiresAt <= now) sessions.delete(k)
      while (requests.length > 0 && requests[0]!.at <= now - RATE_LIMITS.windowMs) requests.shift()
    }

    /** The user for this email (made on first sign-in) and a new session for them. */
    const startSession = (email: string, now: number) => {
      let user = usersByEmail.get(email)
      if (!user) {
        user = { userId: `u_${newToken().slice(0, 16)}`, email, createdAt: new Date(now).toISOString() }
        usersByEmail.set(email, user)
      }
      const session = newToken()
      sessions.set(hash(session), { user, expiresAt: now + SESSION_MAX_AGE_SECONDS * 1000 })
      return { user, session }
    }

    return Accounts.of({
      createSignInToken: (rawEmail) =>
        Effect.suspend(() => {
          const now = Date.now()
          sweep(now)
          const email = normalizeEmail(rawEmail)
          const forEmail = requests.filter((r) => r.email === email)
          const limited = forEmail.length >= RATE_LIMITS.perEmail ? forEmail[0] : requests.length >= RATE_LIMITS.total ? requests[0] : undefined
          if (limited) {
            const retryAfterSeconds = Math.ceil((limited.at + RATE_LIMITS.windowMs - now) / 1000)
            return Effect.fail(new RateLimited({ retryAfterSeconds }))
          }
          requests.push({ email, at: now })
          const token = newToken()
          links.set(hash(token), { email, expiresAt: now + SIGN_IN_LINK_MINUTES * MINUTE })
          return Effect.succeed(token)
        }),
      signIn: (token) =>
        Effect.suspend(() => {
          const now = Date.now()
          sweep(now)
          const key = hash(token)
          const link = links.get(key)
          if (!link) {
            return Effect.fail(new InvalidSignInLink({ message: "This sign-in link has expired or was already used. Ask for a new one." }))
          }
          links.delete(key)
          return Effect.succeed(startSession(link.email, now))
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
          return s && s.expiresAt > Date.now() ? Option.some(s.user) : Option.none()
        }),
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
      accessTokenUser: (token) =>
        Effect.sync(() => {
          if (!token.startsWith(ACCESS_TOKEN_PREFIX)) return Option.none()
          const t = accessTokens.get(hash(token))
          if (!t) return Option.none()
          t.lastUsedAt = new Date().toISOString()
          return Option.some(t.user)
        })
    })
  })
}
