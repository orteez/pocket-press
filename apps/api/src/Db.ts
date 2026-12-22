import { Config, Context, Effect, Layer, Redacted } from "effect"
import pg from "pg"
import { Overloaded } from "./overload.ts"

/** A query that returns its rows. Failures are defects: a database that's down is a 500, not something a handler can recover from. */
export type Query = (sql: string, params?: ReadonlyArray<unknown>) => Effect.Effect<Array<Record<string, any>>>

export interface DbShape {
  readonly query: Query
  /** Run `f` in one transaction: everything it does commits together, or none of it does. */
  readonly tx: <A, E, R = never>(f: (q: Query) => Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
}

export class Db extends Context.Service<Db, DbShape>()("pocketpress/Db") {}

/**
 * Schema changes, in order. Append only: a deployed database has already run the earlier ones.
 * Times are ISO strings (what the API speaks) so they round-trip exactly; expiries are epoch ms.
 */
export const MIGRATIONS: ReadonlyArray<string> = [
  `
  create table users (
    user_id text primary key, email text not null unique, created_at text not null,
    password_hash text, ai boolean not null default true
  );
  create table sessions (
    token_hash text primary key, user_id text not null references users on delete cascade, expires_at bigint not null
  );
  create index sessions_user on sessions (user_id);
  create table sign_in_links (
    token_hash text primary key, email text not null, password_hash text, expires_at bigint not null
  );
  create table access_tokens (
    token_hash text primary key, token_id text not null unique, user_id text not null references users on delete cascade,
    name text not null, created_at text not null, last_used_at text
  );
  create index access_tokens_user on access_tokens (user_id);

  create table posts (
    post_id text primary key, owner_id text not null, title text not null, slug text not null, excerpt text not null,
    tags jsonb not null, archived boolean not null, created_at text not null, updated_at text not null,
    version integer not null, blocks jsonb not null, block_order jsonb not null, seen jsonb not null
  );
  create index posts_owner on posts (owner_id, updated_at desc);
  create unique index posts_owner_slug on posts (owner_id, slug);

  create table fragments (
    fragment_id text primary key, owner_id text not null, created_at text not null, updated_at text not null, data jsonb not null
  );
  create index fragments_owner on fragments (owner_id, created_at desc);

  create table blogs (user_id text primary key, handle text not null unique, settings jsonb not null);
  create table series (
    series_id text primary key, user_id text not null, slug text not null, title text not null, description text not null,
    position serial
  );
  create index series_user on series (user_id, position);
  create table publications (
    post_id text primary key, user_id text not null, slug text not null, published_at text not null, live boolean not null,
    theme_id text, series_id text, revisions jsonb not null
  );
  create index publications_user on publications (user_id, published_at desc);
  `,
  `
  create table invites (
    invite_id text primary key, email text not null, created_at text not null, created_by text not null,
    expires_at bigint not null, used_at text
  );
  create index invites_email on invites (email);
  `,
  `
  create table reports (
    report_id text primary key, handle text not null, post_slug text, reason text not null, details text not null,
    contact text, created_at text not null, resolved_at text
  );
  create index reports_created on reports (created_at desc);
  create table takedowns (user_id text primary key, handle text not null, created_at text not null);
  `,
  // The periodic sweep of expired links and sessions should not scan the tables.
  `
  create index sign_in_links_expires on sign_in_links (expires_at);
  create index sessions_expires on sessions (expires_at);
  `,
  `
  alter table posts add column bytes integer not null default 0;
  update posts set bytes = length(blocks::text);
  `,
  `
  alter table sessions add column ghost_by text references users(user_id) on delete cascade;
  create table audit (
    id bigserial primary key, at text not null, actor text not null, action text not null, target text, detail text
  );
  `,
  // Public keys only. A challenge with a user is for adding a passkey to that account; without one, for signing in.
  `
  create table passkeys (
    credential_id text primary key, passkey_id text not null unique, user_id text not null references users on delete cascade,
    name text not null, public_key text not null, sign_count bigint not null, created_at text not null, last_used_at text
  );
  create index passkeys_user on passkeys (user_id);
  create table passkey_challenges (
    challenge_hash text primary key, user_id text references users on delete cascade, expires_at bigint not null
  );
  create index passkey_challenges_expires on passkey_challenges (expires_at);
  create index passkey_challenges_user on passkey_challenges (user_id);
  `,
  // First-time publishes by new accounts. Kept apart from publications, which go when a post is deleted.
  `
  create table first_publishes (user_id text not null, at text not null);
  create index first_publishes_user on first_publishes (user_id, at);
  `,
  `
  create table ai_consents (user_id text primary key, allowed_at text not null);
  create table ai_calls (
    call_id text primary key, user_id text, month text not null, micro_usd bigint not null, counted boolean not null
  );
  create index ai_calls_month on ai_calls (month, user_id);
  `,
  // Addresses that bounced or complained, which account mail no longer goes to.
  `
  create table mail_blocks (email text primary key, reason text not null, at text not null);
  `,
  // Assistants connected through OAuth. Secrets only as hashes. `used_for` is the connection a code made, so using the code again can end it.
  `
  create table oauth_codes (
    code_hash text primary key, user_id text not null references users on delete cascade, client_id text not null, client_name text not null,
    redirect_uri text not null, challenge text not null, scope text not null, resource text not null, refresh boolean not null,
    expires_at bigint not null, used_for text
  );
  create index oauth_codes_user on oauth_codes (user_id);
  create index oauth_codes_expires on oauth_codes (expires_at);
  create table oauth_connections (
    connection_id text primary key, user_id text not null references users on delete cascade, client_id text not null, client_name text not null,
    scope text not null, resource text not null, created_at text not null, last_used_at text,
    access_hash text not null unique, access_scope text not null, access_expires_at bigint not null,
    family_hash text unique, refresh_hash text, expires_at bigint not null
  );
  create index oauth_connections_user on oauth_connections (user_id);
  create index oauth_connections_expires on oauth_connections (expires_at);
  `,
  // Readers' addresses, by writer. The confirmation token only as a hash; the unsubscribe one as it is, since every email has to carry it.
  `
  create table subscribers (
    user_id text not null, email text not null, status text not null, created_at text not null, confirmed_at text, unsubscribed_at text,
    confirm_hash text unique, expires_at bigint, unsubscribe_token text not null unique,
    primary key (user_id, email)
  );
  create index subscribers_email on subscribers (email);
  create index subscribers_pending on subscribers (expires_at) where status = 'pending';
  `,
  // Reader counts: totals only, nothing about a reader.
  `
  create table post_views (
    owner_id text not null, post_id text not null, day text not null, source text not null, views bigint not null,
    primary key (owner_id, post_id, day, source)
  );
  create index post_views_day on post_views (day);
  `,
  // Pictures: who owns which, how big, and whether it arrived. The bytes are in object storage.
  `
  create table images (
    image_id text primary key, owner_id text not null, type text not null, bytes integer not null, small_bytes integer not null,
    width integer not null, height integer not null, ready boolean not null, created_at text not null
  );
  create index images_owner on images (owner_id);
  `
]

/** Apply any migrations this database hasn't seen. One server at a time (advisory lock), so a rolling deploy can't race itself. */
export const migrate = (pool: pg.Pool) =>
  Effect.promise(async () => {
    const client = await pool.connect()
    try {
      // A deploy may wait on another instance's migration, and a migration may be slow: no timeouts here.
      await client.query("set statement_timeout = 0; set lock_timeout = 0")
      await client.query("select pg_advisory_lock(727274)")
      await client.query("create table if not exists schema_migrations (version integer primary key)")
      const done = new Set((await client.query("select version from schema_migrations")).rows.map((r) => r.version as number))
      for (const [i, sql] of MIGRATIONS.entries()) {
        if (done.has(i + 1)) continue
        await client.query("begin")
        try {
          await client.query(sql)
          await client.query("insert into schema_migrations (version) values ($1)", [i + 1])
          await client.query("commit")
        } catch (err) {
          await client.query("rollback")
          throw err
        }
      }
    } finally {
      await client.query("select pg_advisory_unlock(727274)").catch(() => {})
      await client.query("reset statement_timeout; reset lock_timeout").catch(() => {})
      client.release()
    }
  })

const ignore = () => {}

/** Database waits and timeouts (pool full, slow statement, lock wait) mean "busy": say so, so the caller gets a 503 with Retry-After and not a hang or an opaque 500. */
const busy = (err: unknown): unknown => {
  const e = err as { message?: string; code?: string }
  if (e?.message?.includes("timeout exceeded when trying to connect") || e?.message?.includes("Connection terminated due to connection timeout")) return new Overloaded("The database is busy", 2)
  if (e?.code === "57014" || e?.code === "55P03" || e?.code === "25P03") return new Overloaded("The database took too long", 5) // statement/lock/idle-in-transaction timeout
  return err
}
/** Callers waiting for a connection beyond this many are refused at once rather than queued. */
const MAX_WAITING = 64
const full = (pool: pg.Pool) => { if (pool.waitingCount >= MAX_WAITING) throw new Overloaded("The database is busy", 2) }

export const makeDb = (pool: pg.Pool): DbShape => {
  const broken = new Set<object>()
  const run = (client: { query: pg.Pool["query"] }, guard?: () => void): Query => (sql, params) =>
    Effect.promise(async () => {
      guard?.()
      try { return (await client.query(sql, params as Array<unknown> | undefined)).rows } catch (err) { throw busy(err) }
    })
  return {
    query: run(pool, () => full(pool)),
    tx: (f) =>
      Effect.acquireUseRelease(
        Effect.promise(async () => {
          full(pool)
          const client = await pool.connect().catch((err) => { throw busy(err) })
          // The pool only listens for errors on idle clients. A connection dropped mid-transaction
          // (a restart, Neon scaling to zero) would otherwise be an uncaught 'error' event that kills the server.
          client.on("error", ignore)
          try {
            await client.query("begin")
          } catch (err0) {
            const err = busy(err0)
            // Never hand back (or lose) a connection that couldn't start: the pool would leak one per failure.
            client.off("error", ignore)
            client.release(err0 instanceof Error ? err0 : true)
            throw err
          }
          return client
        }),
        (client) =>
          f(run(client as unknown as { query: pg.Pool["query"] })).pipe(
            Effect.tap(() => Effect.promise(() => client.query("commit"))),
            Effect.onError(() => Effect.promise(() => client.query("rollback")).pipe(Effect.catchCause(() => Effect.sync(() => { broken.add(client) }))))
          ),
        // A connection that couldn't roll back is in an unknown state: close it rather than reuse it.
        (client) => Effect.sync(() => (client.off("error", ignore), client.release(broken.delete(client) ? true : undefined)))
      )
  }
}

/** The database at this URL, migrated and ready, closed when the server stops. */
export const layerFromUrl = (url: string, options: { max?: number } = {}) =>
  Layer.effect(
    Db,
    Effect.gen(function* () {
      // Neon (and most hosts) need TLS; the connection string says so with sslmode=require.
      const pool = yield* Effect.acquireRelease(
        Effect.sync(() => new pg.Pool({
          connectionString: url,
          max: options.max ?? (Number(process.env.DB_POOL_MAX) || 10),
          // Never wait forever for a connection: a full pool answers 503 + Retry-After after a few seconds.
          connectionTimeoutMillis: Number(process.env.DB_CONNECT_TIMEOUT_MS) || 4000,
          // The server cancels any one statement (and gives up on a lock) after this long; an abandoned or runaway query can't hold a connection for ever.
          statement_timeout: Number(process.env.DB_STATEMENT_TIMEOUT_MS) || 20_000,
          lock_timeout: 10_000,
          idle_in_transaction_session_timeout: 30_000,
          query_timeout: (Number(process.env.DB_STATEMENT_TIMEOUT_MS) || 20_000) + 2000,
          idleTimeoutMillis: 30_000
        })),
        (p) => Effect.promise(() => p.end())
      )
      pool.on("error", () => {}) // an idle client dropped by the server: the pool replaces it
      yield* migrate(pool)
      return Db.of(makeDb(pool))
    })
  )

/** DATABASE_URL, when set. */
export const databaseUrl = Config.option(Config.Redacted("DATABASE_URL")).pipe(Effect.map((o) => (o._tag === "Some" ? Redacted.value(o.value) : undefined)))
