import { InvalidSignInLink, RateLimited, SIGN_IN_LINK_MINUTES, type User } from "@pocketpress/schema"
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
  /** The user behind a session token, if the session is live. */
  readonly session: (session: string) => Effect.Effect<Option.Option<User>>
  readonly endSession: (session: string) => Effect.Effect<void>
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

    const sweep = (now: number) => {
      for (const [k, v] of links) if (v.expiresAt <= now) links.delete(k)
      for (const [k, v] of sessions) if (v.expiresAt <= now) sessions.delete(k)
      while (requests.length > 0 && requests[0]!.at <= now - RATE_LIMITS.windowMs) requests.shift()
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
          let user = usersByEmail.get(link.email)
          if (!user) {
            user = { userId: `u_${newToken().slice(0, 16)}`, email: link.email, createdAt: new Date(now).toISOString() }
            usersByEmail.set(link.email, user)
          }
          const session = newToken()
          sessions.set(hash(session), { user, expiresAt: now + SESSION_MAX_AGE_SECONDS * 1000 })
          return Effect.succeed({ user, session })
        }),
      session: (session) =>
        Effect.sync(() => {
          const s = sessions.get(hash(session))
          return s && s.expiresAt > Date.now() ? Option.some(s.user) : Option.none()
        }),
      endSession: (session) => Effect.sync(() => void sessions.delete(hash(session)))
    })
  })
}
