import type { User } from "@pocketpress/schema"
import { Effect, Option } from "effect"
import { createHash, randomBytes, timingSafeEqual } from "node:crypto"

/**
 * Assistants connected through OAuth (docs/adr/0009-mcp-oauth.md). A connection is one writer letting
 * one app in. It holds at most one access token and one refresh token, both stored only as hashes.
 * This file has the rules both stores share and the in-memory store; ConnectionsPg.ts is Postgres.
 */

/** `suggest` includes `read`. There is no permission to edit, delete or publish, because no tool does that. */
export type AssistantScope = "read" | "suggest"
export const ALL_SCOPES: ReadonlyArray<AssistantScope> = ["read", "suggest"]

export const CODE_SECONDS = 60
export const ACCESS_SECONDS = 60 * 60
/** A connection nobody uses for this long ends by itself. Each refresh starts the count again. */
export const REFRESH_DAYS = 30
/** How long a used code is remembered, so that using it again can end the connection it made. */
export const CODE_MEMORY_MS = 10 * 60_000
export const MAX_CONNECTIONS = 20

/** Prefixes, so a leaked secret is easy to recognise and scan for. */
export const CODE_PREFIX = "ppoc_"
export const OAUTH_TOKEN_PREFIX = "ppoa_"
export const REFRESH_PREFIX = "ppor_"
export const CONNECTION_ID = /^con_[A-Za-z0-9_-]{1,40}$/

export interface Connection {
  readonly connectionId: string
  /** What the app calls itself. Anyone can claim any name: show `clientId`'s host beside it. */
  readonly name: string
  readonly clientId: string
  readonly scopes: ReadonlyArray<AssistantScope>
  readonly createdAt: string
  readonly lastUsedAt?: string
}
/** What the writer agreed to on the consent page. */
export interface Consent {
  readonly clientId: string
  readonly clientName: string
  readonly redirectUri: string
  /** PKCE, S256. */
  readonly challenge: string
  readonly scopes: ReadonlyArray<AssistantScope>
  /** The one address the tokens are good for. */
  readonly resource: string
  /** The app said it can use refresh tokens. */
  readonly refresh: boolean
}
export interface CodeUse {
  readonly code: string
  readonly clientId: string
  readonly verifier: string
  /** OAuth 2.0 clients repeat it; 2.1 clients don't. Checked when sent. */
  readonly redirectUri?: string | undefined
}
export interface Issued {
  readonly accessToken: string
  readonly refreshToken?: string
  readonly scopes: ReadonlyArray<AssistantScope>
}

export interface ConnectionsShape {
  /** A single-use code for the app to exchange within CODE_SECONDS. */
  readonly createCode: (user: User, consent: Consent) => Effect.Effect<string>
  /**
   * None for a code that's unknown, used, late, or not this app's. A correct request for a used code
   * means it was copied, so that also ends the connection the code made.
   */
  readonly exchange: (use: CodeUse) => Effect.Effect<Option.Option<Issued>>
  /** Replaces both tokens. An old refresh token means a copy exists: the connection ends. */
  readonly refresh: (token: string, clientId: string, scopes?: ReadonlyArray<AssistantScope>) => Effect.Effect<Option.Option<Issued>>
  /** Who an access token acts for, if it's live, for this address, and the account has AI on. Records the use. */
  readonly tokenUser: (token: string, resource: string) => Effect.Effect<Option.Option<{ readonly user: User; readonly scopes: ReadonlyArray<AssistantScope> }>>
  /** Newest first. */
  readonly list: (user: User) => Effect.Effect<ReadonlyArray<Connection>>
  /** Ending a connection that isn't the user's (or doesn't exist) is a no-op. */
  readonly revoke: (user: User, connectionId: string) => Effect.Effect<void>
}

export const hashSecret = (secret: string) => createHash("sha256").update(secret).digest("base64url")
export const secret = () => randomBytes(32).toString("base64url")
const SECRET_LENGTH = 43

/** S256: the challenge is the hash of the verifier (RFC 7636, 43 to 128 unreserved characters). */
export const verifierMatches = (verifier: string, challenge: string): boolean => {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false
  const actual = Buffer.from(hashSecret(verifier)), expected = Buffer.from(challenge)
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

/**
 * A refresh token has two halves: one that stays the same for the life of the connection, and one
 * that changes every time. The right first half with the wrong second half can only be an earlier
 * token of that connection, so reuse is caught without keeping every token ever issued.
 */
export const splitRefreshToken = (token: string): { readonly family: string } | undefined =>
  token.startsWith(REFRESH_PREFIX) && token.length === REFRESH_PREFIX.length + 2 * SECRET_LENGTH
    ? { family: token.slice(REFRESH_PREFIX.length, REFRESH_PREFIX.length + SECRET_LENGTH) }
    : undefined

export const newTokens = (now: number, options: { readonly refresh: boolean; readonly family?: string }) => {
  const accessToken = OAUTH_TOKEN_PREFIX + secret()
  const accessExpiresAt = now + ACCESS_SECONDS * 1000
  const family = options.family ?? secret()
  const refreshToken = options.refresh ? REFRESH_PREFIX + family + secret() : undefined
  return {
    accessToken, refreshToken, accessExpiresAt,
    accessHash: hashSecret(accessToken),
    familyHash: refreshToken ? hashSecret(family) : null,
    refreshHash: refreshToken ? hashSecret(refreshToken) : null,
    /** When the connection has nothing left that works. */
    expiresAt: refreshToken ? now + REFRESH_DAYS * 24 * 60 * 60_000 : accessExpiresAt
  }
}
export const issued = (t: ReturnType<typeof newTokens>, scopes: ReadonlyArray<AssistantScope>): Issued =>
  ({ accessToken: t.accessToken, ...(t.refreshToken ? { refreshToken: t.refreshToken } : {}), scopes })

/**
 * The scopes for a refresh: what the writer granted, or less when the app asks for less. Never more:
 * an app that repeats its first request after the writer allowed only reading keeps reading.
 */
export const narrowed = (granted: ReadonlyArray<AssistantScope>, asked: ReadonlyArray<AssistantScope> | undefined) =>
  asked === undefined ? granted : granted.filter((s) => asked.includes(s))

interface Row {
  readonly user: User
  readonly connection: Connection
  readonly resource: string
  /** What the current access token may do: the connection's scopes, or fewer. */
  readonly accessScopes: ReadonlyArray<AssistantScope>
  readonly tokens: Pick<ReturnType<typeof newTokens>, "accessHash" | "accessExpiresAt" | "familyHash" | "refreshHash" | "expiresAt">
}

/** In memory, inside the Accounts store: it knows the users and whether they have AI on. */
export const makeConnectionsMemory = (aiOn: (userId: string) => boolean): ConnectionsShape & { readonly forget: (userId: string) => void } => {
  const codes = new Map<string, { readonly user: User; readonly consent: Consent; readonly expiresAt: number; usedFor?: string }>()
  const rows = new Map<string, Row>()
  const sweep = (now: number) => {
    for (const [k, c] of codes) if (c.expiresAt + CODE_MEMORY_MS <= now) codes.delete(k)
    for (const [k, r] of rows) if (r.tokens.expiresAt <= now) rows.delete(k)
  }
  const mine = (user: User) => [...rows.values()].filter((r) => r.user.userId === user.userId)
  /** Only the hashes: the tokens themselves are never kept. */
  const kept = ({ accessHash, accessExpiresAt, familyHash, refreshHash, expiresAt }: ReturnType<typeof newTokens>) =>
    ({ accessHash, accessExpiresAt, familyHash, refreshHash, expiresAt })

  return {
    createCode: (user, consent) =>
      Effect.sync(() => {
        const now = Date.now()
        sweep(now)
        const code = CODE_PREFIX + secret()
        codes.set(hashSecret(code), { user, consent, expiresAt: now + CODE_SECONDS * 1000 })
        return code
      }),
    exchange: ({ code, clientId, redirectUri, verifier }) =>
      Effect.sync(() => {
        const now = Date.now()
        sweep(now)
        const c = codes.get(hashSecret(code))
        if (!c || c.consent.clientId !== clientId || (redirectUri !== undefined && redirectUri !== c.consent.redirectUri) || !verifierMatches(verifier, c.consent.challenge)) return Option.none()
        if (c.usedFor !== undefined) {
          rows.delete(c.usedFor)
          return Option.none()
        }
        if (c.expiresAt <= now || mine(c.user).length >= MAX_CONNECTIONS) return Option.none()
        const connectionId = `con_${secret().slice(0, 12)}`
        c.usedFor = connectionId
        const tokens = newTokens(now, { refresh: c.consent.refresh })
        rows.set(connectionId, {
          user: c.user, resource: c.consent.resource, accessScopes: c.consent.scopes, tokens: kept(tokens),
          connection: { connectionId, name: c.consent.clientName, clientId, scopes: c.consent.scopes, createdAt: new Date(now).toISOString() }
        })
        return Option.some(issued(tokens, c.consent.scopes))
      }),
    refresh: (token, clientId, asked) =>
      Effect.sync(() => {
        const now = Date.now()
        sweep(now)
        const parts = splitRefreshToken(token)
        const family = parts && hashSecret(parts.family)
        const row = family && [...rows.values()].find((r) => r.tokens.familyHash === family)
        if (!parts || !row || row.connection.clientId !== clientId) return Option.none()
        const id = row.connection.connectionId
        if (row.tokens.refreshHash !== hashSecret(token)) {
          rows.delete(id)
          return Option.none()
        }
        const scopes = narrowed(row.connection.scopes, asked)
        const tokens = newTokens(now, { refresh: true, family: parts.family })
        rows.set(id, { ...row, accessScopes: scopes, tokens: kept(tokens) })
        return Option.some(issued(tokens, scopes))
      }),
    tokenUser: (token, resource) =>
      Effect.sync(() => {
        const now = Date.now()
        const hash = hashSecret(token)
        const row = [...rows.values()].find((r) => r.tokens.accessHash === hash)
        if (!row || row.tokens.accessExpiresAt <= now || row.resource !== resource || !aiOn(row.user.userId)) return Option.none()
        rows.set(row.connection.connectionId, { ...row, connection: { ...row.connection, lastUsedAt: new Date(now).toISOString() } })
        return Option.some({ user: row.user, scopes: row.accessScopes })
      }),
    list: (user) =>
      Effect.sync(() => {
        sweep(Date.now())
        return mine(user).map((r) => r.connection).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      }),
    revoke: (user, connectionId) =>
      Effect.sync(() => {
        if (rows.get(connectionId)?.user.userId === user.userId) rows.delete(connectionId)
      }),
    forget: (userId) => {
      for (const [k, c] of codes) if (c.user.userId === userId) codes.delete(k)
      for (const [k, r] of rows) if (r.user.userId === userId) rows.delete(k)
    }
  }
}
