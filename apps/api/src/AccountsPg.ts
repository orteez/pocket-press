import {
  ACCESS_TOKEN_PREFIX, AlreadyMember, GHOST_MINUTES, INVITE_DAYS, InvalidCredentials, InvalidSignInLink, MAX_ACCESS_TOKENS, MAX_PASSKEYS, PASSKEY_CHALLENGE_MINUTES, PasskeyRefused, PasswordNeeded, RateLimited, SIGN_IN_LINK_MINUTES, TooManyAccessTokens,
  type AccessToken, type AuditEntry, type Invite, type Passkey, type User
} from "@pocketpress/schema"
import { Effect, Layer, Option, Schedule } from "effect"
import { createHash, randomBytes } from "node:crypto"
import { Accounts, BUSY, checkPassword, hashing, hashPassword, makeGuard, MAX_SESSIONS_PER_USER, normalizeEmail, forget, rateLimited, record, SESSION_MAX_AGE_SECONDS, SWEEP_EVERY_MS, DUMMY_HASH, PASSKEY_EXISTS, PASSWORD_NEEDED, TOO_MANY_PASSKEYS } from "./Accounts.ts"
import { makeConnectionsPg, sweepConnections } from "./ConnectionsPg.ts"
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
const passkeyOf = (r: Record<string, any>): Passkey => ({
  passkeyId: r.passkey_id, name: r.name, createdAt: r.created_at, ...(r.last_used_at ? { lastUsedAt: r.last_used_at as string } : {})
})

/**
 * Users, sessions, sign-in links, passwords, passkeys and access tokens in Postgres. Tokens are stored hashed.
 * Rate limits stay in this process's memory: they only need to slow guessing down, and a restart
 * clearing them is harmless.
 */
export const accountsPg = Layer.effect(
  Accounts,
  Effect.gen(function* () {
    const db = yield* Db
    const guard = makeGuard()
    /** Expired sign-in links and sessions would otherwise sit in the tables for good: sweep on a timer, not per request. */
    const sweepExpired = db.query("delete from sign_in_links where expires_at <= $1", [Date.now()]).pipe(
      Effect.andThen(Effect.suspend(() => db.query("delete from sessions where expires_at <= $1", [Date.now()]))),
      Effect.andThen(Effect.suspend(() => db.query("delete from passkey_challenges where expires_at <= $1", [Date.now()]))),
      Effect.andThen(sweepConnections(db)),
      Effect.catchCause((cause) => Effect.logWarning("Sweeping expired sign-in links failed", cause))
    )
    yield* sweepExpired.pipe(Effect.repeat(Schedule.spaced(SWEEP_EVERY_MS * 10)), Effect.forkScoped)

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
          // Passkeys too: one added by someone who got in would otherwise let them straight back.
          yield* q("delete from passkeys where user_id = $1", [user.userId])
          yield* q("delete from passkey_challenges where user_id = $1", [user.userId])
        }
        const session = newToken()
        // Keep the newest sessions only: sign-ins in a loop can't pile up sessions for one account.
        yield* q(
          "delete from sessions where user_id = $1 and token_hash not in (select token_hash from sessions where user_id = $1 order by expires_at desc limit $2)",
          [user.userId, MAX_SESSIONS_PER_USER - 1]
        )
        yield* q("insert into sessions (token_hash, user_id, expires_at) values ($1, $2, $3)", [hash(session), user.userId, now + SESSION_MAX_AGE_SECONDS * 1000])
        return { user, session, passwordChanged: passwordHash !== undefined && created[0] === undefined }
      })

    return Accounts.of({
      connections: makeConnectionsPg(db),
      createSignInToken: (rawEmail, password, client = "unknown") =>
        Effect.gen(function* () {
          const now = Date.now()
          const email = normalizeEmail(rawEmail)
          const rules = guard.linkRules(email, client)
          const limited = rateLimited(rules, now)
          if (limited) return yield* limited
          record(rules, now)
          // Hash only once the request is allowed: scrypt is the expensive part.
          const passwordHash = password === undefined ? undefined : yield* hashing(() => hashPassword(password)).pipe(Effect.tapError(() => Effect.sync(() => forget(rules))))
          const token = newToken()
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
          const right = !wanted ? true : password === undefined ? false : yield* hashing(() => checkPassword(password, wanted)).pipe(Effect.catchTag("RateLimited", () => Effect.fail(new PasswordNeeded({ message: BUSY }))))
          if (wanted && !right) {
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
      signInWithPassword: (rawEmail, password, client = "unknown") =>
        Effect.gen(function* () {
          const now = Date.now()
          const email = normalizeEmail(rawEmail)
          const rules = guard.failureRules(email, client)
          const limited = rateLimited(rules, now)
          if (limited) return yield* limited
          // Counted before the (slow) check, so parallel guesses can't all slip under the limit.
          record(rules, now)
          const stored = (yield* db.query("select password_hash from users where email = $1", [email]))[0]?.password_hash as string | null | undefined
          // Same work whether or not the account (or its password) exists.
          const ok = (yield* hashing(() => checkPassword(password, stored ?? DUMMY_HASH)).pipe(Effect.tapError(() => Effect.sync(() => forget(rules))))) && stored != null
          if (!ok) return yield* new InvalidCredentials({ message: "Wrong email or password." })
          forget(rules)
          return yield* db.tx((q) => startSession(q, email, now))
        }),
      session: (session) =>
        Effect.map(
          db.query(
            `select u.user_id, u.email, u.created_at, s.ghost_by as ghost_by_id, g.email as ghost_by, s.expires_at from sessions s join users u using (user_id)
             left join users g on g.user_id = s.ghost_by where s.token_hash = $1 and s.expires_at > $2`,
            [hash(session), Date.now()]
          ),
          (rows) => {
            const r = rows[0]
            if (!r) return Option.none<User>()
            // Never downgrade a ghost session to read-write if the owner row vanished.
            if (r.ghost_by_id && !r.ghost_by) return Option.none<User>()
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
            if (rows[0]) return { ...inviteOf(rows[0]), isNew: false }
            const id = `inv_${newToken().slice(0, 12)}`
            return { isNew: true, ...inviteOf((yield* q(
              "insert into invites (invite_id, email, created_at, created_by, expires_at) values ($1,$2,$3,$4,$5) returning *",
              [id, email, new Date(now).toISOString(), by.email, expires]
            ))[0]!) }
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
      createPasskeyChallenge: (user) =>
        Effect.gen(function* () {
          const challenge = newToken()
          yield* db.query(
            "insert into passkey_challenges (challenge_hash, user_id, expires_at) values ($1, $2, $3)",
            [hash(challenge), user?.userId ?? null, Date.now() + PASSKEY_CHALLENGE_MINUTES * MINUTE]
          )
          return challenge
        }),
      takePasskeyChallenge: (challenge, user) =>
        Effect.map(
          db.query("delete from passkey_challenges where challenge_hash = $1 returning user_id, expires_at", [hash(challenge)]),
          ([c]) => c !== undefined && Number(c.expires_at) > Date.now() && c.user_id === (user?.userId ?? null)
        ),
      addPasskey: (user, { name, credentialId, publicKey, signCount }) =>
        db.tx((q) =>
          Effect.gen(function* () {
            // One writer at a time per user, so the limit can't be raced past.
            yield* q("select pg_advisory_xact_lock(hashtext($1))", [user.userId])
            if ((yield* q("select 1 from passkeys where credential_id = $1", [credentialId]))[0]) return yield* new PasskeyRefused({ message: PASSKEY_EXISTS })
            const count = Number((yield* q("select count(*) as n from passkeys where user_id = $1", [user.userId]))[0]!.n)
            if (count >= MAX_PASSKEYS) return yield* new PasskeyRefused({ message: TOO_MANY_PASSKEYS })
            const rows = yield* q(
              `insert into passkeys (credential_id, passkey_id, user_id, name, public_key, sign_count, created_at)
               values ($1,$2,$3,$4,$5,$6,$7) on conflict (credential_id) do nothing returning passkey_id, name, created_at`,
              [credentialId, `pk_${newToken().slice(0, 12)}`, user.userId, name.trim(), publicKey, signCount, new Date().toISOString()]
            )
            if (!rows[0]) return yield* new PasskeyRefused({ message: PASSKEY_EXISTS })
            return passkeyOf(rows[0])
          })
        ),
      listPasskeys: (user) =>
        Effect.map(
          db.query("select credential_id, passkey_id, name, created_at, last_used_at from passkeys where user_id = $1 order by created_at desc", [user.userId]),
          (rows) => rows.map((r) => ({ ...passkeyOf(r), credentialId: r.credential_id as string }))
        ),
      removePasskey: (user, passkeyId) =>
        Effect.asVoid(db.query("delete from passkeys where passkey_id = $1 and user_id = $2", [passkeyId, user.userId])),
      findPasskey: (credentialId) =>
        Effect.map(
          db.query(
            "select p.public_key, p.sign_count, u.user_id, u.email, u.created_at from passkeys p join users u using (user_id) where p.credential_id = $1",
            [credentialId]
          ),
          ([r]) => (r ? Option.some({ credentialId, publicKey: r.public_key as string, signCount: Number(r.sign_count), user: userOf(r) }) : Option.none())
        ),
      signInWithPasskey: (credentialId, signCount) =>
        db.tx((q) =>
          Effect.gen(function* () {
            const now = Date.now()
            // Hold the user row, so an account being deleted at this moment can't be made anew by the session.
            const owner = (yield* q("select u.email from passkeys p join users u using (user_id) where p.credential_id = $1 for share of u", [credentialId]))[0]
            if (!owner) return Option.none<{ user: User; session: string }>()
            // The counter rule (`countsUp`) in the update itself, so two uses of one signature can't both pass.
            const used = yield* q(
              `update passkeys set sign_count = $2::bigint, last_used_at = $3
               where credential_id = $1 and (sign_count < $2::bigint or (sign_count = 0 and $2::bigint = 0)) returning 1`,
              [credentialId, signCount, new Date(now).toISOString()]
            )
            if (!used[0]) return Option.none<{ user: User; session: string }>()
            return Option.some(yield* startSession(q, owner.email as string, now))
          })
        ),
      deleteAccount: (user) =>
        Effect.asVoid(db.tx((q) =>
          Effect.gen(function* () {
            // Sessions, access tokens, connected assistants and passkeys go with the user row (on delete cascade).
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
