import { Config, Context, Effect, Layer, Redacted } from "effect"
import pg from "pg"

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
  `
]

/** Apply any migrations this database hasn't seen. One server at a time (advisory lock), so a rolling deploy can't race itself. */
export const migrate = (pool: pg.Pool) =>
  Effect.promise(async () => {
    const client = await pool.connect()
    try {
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
      client.release()
    }
  })

const ignore = () => {}

export const makeDb = (pool: pg.Pool): DbShape => {
  const broken = new Set<object>()
  const run = (client: { query: pg.Pool["query"] }): Query => (sql, params) =>
    Effect.promise(async () => (await client.query(sql, params as Array<unknown> | undefined)).rows)
  return {
    query: run(pool),
    tx: (f) =>
      Effect.acquireUseRelease(
        Effect.promise(async () => {
          const client = await pool.connect()
          // The pool only listens for errors on idle clients. A connection dropped mid-transaction
          // (a restart, Neon scaling to zero) would otherwise be an uncaught 'error' event that kills the server.
          client.on("error", ignore)
          try {
            await client.query("begin")
          } catch (err) {
            // Never hand back (or lose) a connection that couldn't start: the pool would leak one per failure.
            client.off("error", ignore)
            client.release(err instanceof Error ? err : true)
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
        Effect.sync(() => new pg.Pool({ connectionString: url, max: options.max ?? 5 })),
        (p) => Effect.promise(() => p.end())
      )
      pool.on("error", () => {}) // an idle client dropped by the server: the pool replaces it
      yield* migrate(pool)
      return Db.of(makeDb(pool))
    })
  )

/** DATABASE_URL, when set. */
export const databaseUrl = Config.option(Config.Redacted("DATABASE_URL")).pipe(Effect.map((o) => (o._tag === "Some" ? Redacted.value(o.value) : undefined)))
