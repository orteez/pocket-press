import {
  ACCESS_TOKEN_PREFIX, AlreadyMember, GHOST_MINUTES, INVITE_DAYS, InvalidCredentials, InvalidSignInLink, MAX_ACCESS_TOKENS, PasswordNeeded, RateLimited, SIGN_IN_LINK_MINUTES, TooManyAccessTokens,
  type AccessToken, type AuditEntry, type Invite, type User
} from "@pocketpress/schema"
import { Effect, Layer, Option } from "effect"
import { createHash, randomBytes } from "node:crypto"
import { Accounts, checkPassword, hashPassword, normalizeEmail, RATE_LIMITS, SESSION_MAX_AGE_SECONDS, DUMMY_HASH, PASSWORD_NEEDED } from "./Accounts.ts"
import { Db, type Query } from "./Db.ts"

const MINUTE = 60_000
const hash = (token: string) => createHash("sha256").update(token).digest("base64url")
const newToken = () => randomBytes(32).toString("base64url")

const userOf = (r: Record<string, any>): User => ({ userId: r.user_id, email: r.email, createdAt: r.created_at })
const inviteOf = (r: Record<string, any>): Invite => ({
  inviteId: r.invite_id, email: r.email, createdAt: r.created_at, createdBy: r.created_by, expiresAt: new Date(Number(r.expires_at)).toISOString(),
  ...(r.used_at ? { usedAt: r.used_at as string } : {})
})
const tokenOf = (r: Record<string, any>): AccessToken => ({
  tokenId: r.token_id, name: r.name, createdAt: r.created_at, ...(r.last_used_at ? { lastUsedAt: r.last_used_at as string } : {})
})

/**
 * Users, sessions, sign-in links, passwords and access tokens in Postgres. Tokens are stored hashed.
 * Rate limits stay in this process's memory: they only need to slow guessing down, and a restart
 * clearing them is harmless.
 */
export const accountsPg = Layer.effect(
  Accounts,
  Effect.gen(function* () {
    const db = yield* Db
    const requests: Array<{ email: string; at: number }> = []
    const failures: Array<{ email: string; at: number }> = []
    const sweepLimits = (now: number) => {
      while (failures.length > 0 && failures[0]!.at <= now - RATE_LIMITS.windowMs) failures.shift()
      while (requests.length > 0 && requests[0]!.at <= now - RATE_LIMITS.windowMs) requests.shift()
    }

    /** The user for this email (made on first sign-in) and a new session for them. */
    const startSession = (q: Query, email: string, now: number, passwordHash?: string) =>
      Effect.gen(function* () {
        const created = yield* q(
          "insert into users (user_id, email, created_at) values ($1, $2, $3) on conflict (email) do nothing returning user_id",
          [`u_${newToken().slice(0, 16)}`, email, new Date(now).toISOString()]
        )
        // Joining uses up the invitation.
        if (created[0]) yield* q("update invites set used_at = $2 where email = $1 and used_at is null and expires_at > $3", [email, new Date(now).toISOString(), now])
        const user = userOf((yield* q("select user_id, email, created_at from users where email = $1", [email]))[0]!)
        if (passwordHash) {
          yield* q("update users set password_hash = $2 where email = $1", [email, passwordHash])
          // A new password ends every other session: whoever had the old one is out.
          yield* q("delete from sessions where user_id = $1", [user.userId])
        }
        const session = newToken()
        yield* q("insert into sessions (token_hash, user_id, expires_at) values ($1, $2, $3)", [hash(session), user.userId, now + SESSION_MAX_AGE_SECONDS * 1000])
        return { user, session }
      })

    return Accounts.of({
      createSignInToken: (rawEmail, password) =>
        Effect.gen(function* () {
          const now = Date.now()
          sweepLimits(now)
          const email = normalizeEmail(rawEmail)
          const forEmail = requests.filter((r) => r.email === email)
          const limited = forEmail.length >= RATE_LIMITS.perEmail ? forEmail[0] : requests.length >= RATE_LIMITS.total ? requests[0] : undefined
          if (limited) return yield* new RateLimited({ retryAfterSeconds: Math.ceil((limited.at + RATE_LIMITS.windowMs - now) / 1000) })
          requests.push({ email, at: now })
          // Hash only once the request is allowed: scrypt is the expensive part.
          const passwordHash = password === undefined ? undefined : yield* Effect.promise(() => hashPassword(password))
          const token = newToken()
          yield* db.query("delete from sign_in_links where expires_at <= $1", [now])
          yield* db.query("delete from sessions where expires_at <= $1", [now])
          yield* db.query(
            "insert into sign_in_links (token_hash, email, password_hash, expires_at) values ($1, $2, $3, $4)",
            [hash(token), email, passwordHash ?? null, now + SIGN_IN_LINK_MINUTES * MINUTE]
          )
          return token
        }),
      signIn: (token, password) =>
        Effect.gen(function* () {
          // A link that sets a password needs that password typed, so nobody can choose someone else's.
          const peek = (yield* db.query("select password_hash from sign_in_links where token_hash = $1", [hash(token)]))[0]
          const wanted = peek?.password_hash as string | null | undefined
          if (wanted && (password === undefined || !(yield* Effect.promise(() => checkPassword(password, wanted))))) {
            return yield* new PasswordNeeded({ message: password === undefined ? PASSWORD_NEEDED : "That isn't the password you chose. Try again." })
          }
          return yield* db.tx((q) =>
            Effect.gen(function* () {
              const now = Date.now()
              const rows = yield* q("delete from sign_in_links where token_hash = $1 returning email, password_hash, expires_at", [hash(token)])
              const link = rows[0]
              if (!link || Number(link.expires_at) <= now || (link.password_hash ?? undefined) !== (wanted ?? undefined)) {
                return yield* new InvalidSignInLink({ message: "This sign-in link has expired or was already used. Ask for a new one." })
              }
              return yield* startSession(q, link.email, now, link.password_hash ?? undefined)
            })
          )
        }),
      signInVerified: (rawEmail) => db.tx((q) => startSession(q, normalizeEmail(rawEmail), Date.now())),
      signInWithPassword: (rawEmail, password) =>
        Effect.gen(function* () {
          const now = Date.now()
          sweepLimits(now)
          const email = normalizeEmail(rawEmail)
          const recent = failures.filter((f) => f.email === email)
          if (recent.length >= RATE_LIMITS.passwordFailures) {
            return yield* new RateLimited({ retryAfterSeconds: Math.ceil((recent[0]!.at + RATE_LIMITS.windowMs - now) / 1000) })
          }
          // Counted before the (slow) check, so parallel guesses can't all slip under the limit.
          const attempt = { email, at: now }
          failures.push(attempt)
          const stored = (yield* db.query("select password_hash from users where email = $1", [email]))[0]?.password_hash as string | null | undefined
          // Same work whether or not the account (or its password) exists.
          const ok = (yield* Effect.promise(() => checkPassword(password, stored ?? DUMMY_HASH))) && stored != null
          if (!ok) return yield* new InvalidCredentials({ message: "Wrong email or password." })
          const at = failures.indexOf(attempt)
          if (at >= 0) failures.splice(at, 1)
          return yield* db.tx((q) => startSession(q, email, now))
        }),
      session: (session) =>
        Effect.map(
          db.query(
            `select u.user_id, u.email, u.created_at, g.email as ghost_by, s.expires_at from sessions s join users u using (user_id)
             left join users g on g.user_id = s.ghost_by where s.token_hash = $1 and s.expires_at > $2`,
            [hash(session), Date.now()]
          ),
          (rows) => {
            const r = rows[0]
            if (!r) return Option.none<User>()
            return Option.some(r.ghost_by ? { ...userOf(r), ghost: { by: r.ghost_by as string, readOnly: true, expiresAt: new Date(Number(r.expires_at)).toISOString() } } : userOf(r))
          }
        ),
      findUser: (rawEmail) =>
        Effect.map(db.query("select user_id, email, created_at from users where email = $1", [normalizeEmail(rawEmail)]), (rows) => rows[0] ? Option.some(userOf(rows[0])) : Option.none()),
      listUsers: (query, limit) =>
        Effect.map(
          db.query(
            "select user_id, email, created_at from users where $1 = '' or position($1 in email) > 0 order by created_at desc limit $2",
            [query.trim().toLowerCase(), limit]
          ),
          (rows) => rows.map(userOf)
        ),
      startGhost: (by, target) =>
        Effect.gen(function* () {
          const session = newToken()
          const expiresAt = Date.now() + GHOST_MINUTES * MINUTE
          yield* db.query("insert into sessions (token_hash, user_id, expires_at, ghost_by) values ($1, $2, $3, $4)", [hash(session), target.userId, expiresAt, by.userId])
          return { session, user: { ...target, ghost: { by: by.email, readOnly: true, expiresAt: new Date(expiresAt).toISOString() } } }
        }),
      exitGhost: (session) =>
        db.tx((q) =>
          Effect.gen(function* () {
            const gone = yield* q("delete from sessions where token_hash = $1 and ghost_by is not null returning ghost_by", [hash(session)])
            const ownerId = gone[0]?.ghost_by as string | undefined
            if (!ownerId) return Option.none<{ user: User; session: string }>()
            const owner = (yield* q("select user_id, email, created_at from users where user_id = $1", [ownerId]))[0]
            if (!owner) return Option.none<{ user: User; session: string }>()
            const fresh = newToken()
            yield* q("insert into sessions (token_hash, user_id, expires_at) values ($1, $2, $3)", [hash(fresh), ownerId, Date.now() + SESSION_MAX_AGE_SECONDS * 1000])
            return Option.some({ user: userOf(owner), session: fresh })
          })
        ),
      recordAudit: (entry) =>
        Effect.asVoid(db.query("insert into audit (at, actor, action, target, detail) values ($1,$2,$3,$4,$5)", [new Date().toISOString(), entry.actor, entry.action, entry.target ?? null, entry.detail ?? null])),
      listAudit: (limit) =>
        Effect.map(db.query("select at, actor, action, target, detail from audit order by id desc limit $1", [limit]), (rows) =>
          rows.map((r): AuditEntry => ({ at: r.at, actor: r.actor, action: r.action, ...(r.target ? { target: r.target } : {}), ...(r.detail ? { detail: r.detail } : {}) }))),
      endSession: (session) => Effect.asVoid(db.query("delete from sessions where token_hash = $1", [hash(session)])),
      userExists: (rawEmail) =>
        Effect.map(db.query("select 1 from users where email = $1", [normalizeEmail(rawEmail)]), (rows) => rows.length > 0),
      createInvite: (by, rawEmail) =>
        db.tx((q) =>
          Effect.gen(function* () {
            const email = normalizeEmail(rawEmail)
            yield* q("select pg_advisory_xact_lock(hashtext($1))", [`invite:${email}`])
            if ((yield* q("select 1 from users where email = $1", [email]))[0]) return yield* new AlreadyMember({ message: "They already have an account." })
            const now = Date.now()
            const expires = now + INVITE_DAYS * 24 * 60 * MINUTE
            const rows = yield* q(
              "update invites set expires_at = $2 where email = $1 and used_at is null returning *",
              [email, expires]
            )
            if (rows[0]) return inviteOf(rows[0])
            const id = `inv_${newToken().slice(0, 12)}`
            return inviteOf((yield* q(
              "insert into invites (invite_id, email, created_at, created_by, expires_at) values ($1,$2,$3,$4,$5) returning *",
              [id, email, new Date(now).toISOString(), by.email, expires]
            ))[0]!)
          })
        ),
      listInvites: Effect.map(db.query("select * from invites order by created_at desc"), (rows) => rows.map(inviteOf)),
      revokeInvite: (inviteId) =>
        db.tx((q) =>
          Effect.gen(function* () {
            const gone = yield* q("delete from invites where invite_id = $1 returning email", [inviteId])
            // A sign-in link already sent to someone with no account yet would otherwise still let them in.
            if (gone[0]) yield* q("delete from sign_in_links where email = $1 and not exists (select 1 from users where email = $1)", [gone[0].email])
          })
        ),
      hasOpenInvite: (rawEmail) =>
        Effect.map(db.query("select 1 from invites where email = $1 and used_at is null and expires_at > $2", [normalizeEmail(rawEmail), Date.now()]), (rows) => rows.length > 0),
      settings: (user) =>
        Effect.map(db.query("select ai from users where user_id = $1", [user.userId]), (rows) => ({ ai: rows[0]?.ai ?? true })),
      updateSettings: (user, settings) =>
        Effect.as(db.query("update users set ai = $2 where user_id = $1", [user.userId, settings.ai]), settings),
      createAccessToken: (user, name) =>
        db.tx((q) =>
          Effect.gen(function* () {
            // One writer at a time per user, so the limit can't be raced past.
            yield* q("select pg_advisory_xact_lock(hashtext($1))", [user.userId])
            const count = Number((yield* q("select count(*) as n from access_tokens where user_id = $1", [user.userId]))[0]!.n)
            if (count >= MAX_ACCESS_TOKENS) return yield* new TooManyAccessTokens({ max: MAX_ACCESS_TOKENS })
            const token = ACCESS_TOKEN_PREFIX + newToken()
            const entry = { tokenId: `tok_${newToken().slice(0, 12)}`, name: name.trim(), createdAt: new Date().toISOString() }
            yield* q(
              "insert into access_tokens (token_hash, token_id, user_id, name, created_at) values ($1,$2,$3,$4,$5)",
              [hash(token), entry.tokenId, user.userId, entry.name, entry.createdAt]
            )
            return { ...entry, token }
          })
        ),
      listAccessTokens: (user) =>
        Effect.map(db.query("select token_id, name, created_at, last_used_at from access_tokens where user_id = $1 order by created_at desc", [user.userId]), (rows) => rows.map(tokenOf)),
      revokeAccessToken: (user, tokenId) =>
        Effect.asVoid(db.query("delete from access_tokens where token_id = $1 and user_id = $2", [tokenId, user.userId])),
      deleteAccount: (user) =>
        Effect.asVoid(db.tx((q) =>
          Effect.gen(function* () {
            // Sessions and access tokens go with the user row (on delete cascade).
            yield* q("delete from sign_in_links where email = $1", [user.email])
            yield* q("delete from invites where email = $1", [user.email])
            yield* q("delete from sessions where ghost_by = $1", [user.userId])
            yield* q("delete from users where user_id = $1", [user.userId])
          })
        )),
      accessTokenUser: (token) =>
        Effect.gen(function* () {
          if (!token.startsWith(ACCESS_TOKEN_PREFIX)) return Option.none<User>()
          // Assistants switched off in settings: the token stays, but doesn't work until they're back on.
          const rows = yield* db.query(
            `update access_tokens t set last_used_at = $2 from users u
             where t.token_hash = $1 and u.user_id = t.user_id and u.ai
             returning u.user_id, u.email, u.created_at`,
            [hash(token), new Date().toISOString()]
          )
          return rows[0] ? Option.some(userOf(rows[0])) : Option.none<User>()
        })
    })
  })
)
