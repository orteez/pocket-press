import { Effect, Option } from "effect"
import {
  CODE_MEMORY_MS, CODE_PREFIX, CODE_SECONDS, hashSecret, issued, MAX_CONNECTIONS, narrowed, newTokens, secret, splitRefreshToken, verifierMatches,
  type AssistantScope, type Connection, type ConnectionsShape, type Issued
} from "./Connections.ts"
import type { DbShape, Query } from "./Db.ts"

const scopesOf = (raw: string) => raw.split(" ") as Array<AssistantScope>
const connectionOf = (r: Record<string, any>): Connection => ({
  connectionId: r.connection_id, name: r.client_name, clientId: r.client_id, scopes: scopesOf(r.scope), createdAt: r.created_at,
  ...(r.last_used_at ? { lastUsedAt: r.last_used_at as string } : {})
})
const none = Option.none<Issued>()

/** Used codes past their memory, and connections with nothing left that works. */
export const sweepConnections = (db: DbShape) =>
  Effect.andThen(
    Effect.suspend(() => db.query("delete from oauth_codes where expires_at <= $1", [Date.now() - CODE_MEMORY_MS])),
    Effect.suspend(() => db.query("delete from oauth_connections where expires_at <= $1", [Date.now()]))
  )

/**
 * Connected assistants in Postgres. Refusals inside a transaction are returned, not raised: raising
 * would roll back the very delete that ends a connection whose code or token was copied.
 */
export const makeConnectionsPg = (db: DbShape): ConnectionsShape => {
  /** Hold the owner's row first, always: an account being deleted at this moment then waits or is already gone, and never deadlocks with us. */
  const holdOwner = (q: Query, table: "oauth_codes" | "oauth_connections", column: "code_hash" | "family_hash", hash: string) =>
    q(`select 1 from users where user_id = (select user_id from ${table} where ${column} = $1) for share`, [hash])
  const end = (q: Query, connectionId: string) => Effect.as(q("delete from oauth_connections where connection_id = $1", [connectionId]), none)

  return {
    createCode: (user, consent) =>
      Effect.gen(function* () {
        const code = CODE_PREFIX + secret()
        yield* db.query(
          `insert into oauth_codes (code_hash, user_id, client_id, client_name, redirect_uri, challenge, scope, resource, refresh, expires_at)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [hashSecret(code), user.userId, consent.clientId, consent.clientName, consent.redirectUri, consent.challenge, consent.scopes.join(" "), consent.resource, consent.refresh, Date.now() + CODE_SECONDS * 1000]
        )
        return code
      }),
    exchange: ({ code, clientId, redirectUri, verifier }) =>
      db.tx((q) =>
        Effect.gen(function* () {
          const hash = hashSecret(code)
          yield* holdOwner(q, "oauth_codes", "code_hash", hash)
          const c = (yield* q("select * from oauth_codes where code_hash = $1 for update", [hash]))[0]
          if (!c || c.client_id !== clientId || (redirectUri !== undefined && redirectUri !== c.redirect_uri) || !verifierMatches(verifier, c.challenge)) return none
          if (c.used_for !== null) return yield* end(q, c.used_for)
          const now = Date.now()
          if (Number(c.expires_at) <= now) return none
          // One at a time per user, so the limit can't be raced past.
          yield* q("select pg_advisory_xact_lock(hashtext($1))", [c.user_id])
          const count = Number((yield* q("select count(*) as n from oauth_connections where user_id = $1 and expires_at > $2", [c.user_id, now]))[0]!.n)
          if (count >= MAX_CONNECTIONS) return none
          const connectionId = `con_${secret().slice(0, 12)}`
          const t = newTokens(now, { refresh: c.refresh })
          yield* q("update oauth_codes set used_for = $2 where code_hash = $1", [hash, connectionId])
          yield* q(
            `insert into oauth_connections (connection_id, user_id, client_id, client_name, scope, resource, created_at, access_hash, access_scope, access_expires_at, family_hash, refresh_hash, expires_at)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$5,$9,$10,$11,$12)`,
            [connectionId, c.user_id, clientId, c.client_name, c.scope, c.resource, new Date(now).toISOString(), t.accessHash, t.accessExpiresAt, t.familyHash, t.refreshHash, t.expiresAt]
          )
          return Option.some(issued(t, scopesOf(c.scope)))
        })
      ),
    refresh: (token, clientId, asked) => {
      const parts = splitRefreshToken(token)
      if (!parts) return Effect.succeed(none)
      return db.tx((q) =>
        Effect.gen(function* () {
          const family = hashSecret(parts.family)
          yield* holdOwner(q, "oauth_connections", "family_hash", family)
          // The row lock makes two uses of one token take turns, so the second is seen as reuse.
          const row = (yield* q("select * from oauth_connections where family_hash = $1 for update", [family]))[0]
          const now = Date.now()
          if (!row || Number(row.expires_at) <= now || row.client_id !== clientId) return none
          if (row.refresh_hash !== hashSecret(token)) return yield* end(q, row.connection_id)
          const scopes = narrowed(scopesOf(row.scope), asked)
          const t = newTokens(now, { refresh: true, family: parts.family })
          yield* q(
            "update oauth_connections set access_hash = $2, access_scope = $3, access_expires_at = $4, refresh_hash = $5, expires_at = $6 where connection_id = $1",
            [row.connection_id, t.accessHash, scopes.join(" "), t.accessExpiresAt, t.refreshHash, t.expiresAt]
          )
          return Option.some(issued(t, scopes))
        })
      )
    },
    tokenUser: (token, resource) =>
      Effect.map(
        db.query(
          `update oauth_connections c set last_used_at = $3 from users u
           where c.access_hash = $1 and c.resource = $2 and c.access_expires_at > $4 and u.user_id = c.user_id and u.ai
           returning u.user_id, u.email, u.created_at as joined, c.access_scope`,
          [hashSecret(token), resource, new Date().toISOString(), Date.now()]
        ),
        ([r]) => r ? Option.some({ user: { userId: r.user_id as string, email: r.email as string, createdAt: r.joined as string }, scopes: scopesOf(r.access_scope) }) : Option.none()
      ),
    list: (user) =>
      Effect.map(db.query("select * from oauth_connections where user_id = $1 and expires_at > $2 order by created_at desc", [user.userId, Date.now()]), (rows) => rows.map(connectionOf)),
    revoke: (user, connectionId) =>
      Effect.asVoid(db.query("delete from oauth_connections where connection_id = $1 and user_id = $2", [connectionId, user.userId]))
  }
}
