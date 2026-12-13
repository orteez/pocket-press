import { createHash, createPublicKey, randomBytes, sign, verify } from "node:crypto"

/**
 * The small part of OpenID Connect that "Sign in with Google / Apple" needs: the authorization
 * code flow with PKCE, and checking the ID token the provider returns. Plain functions with no
 * server types, so they're tested against a local fake provider (e2e/oidc-mock.ts).
 */

export type ProviderId = "google" | "apple"

export interface Discovery {
  readonly issuer: string
  readonly authorization_endpoint: string
  readonly token_endpoint: string
  readonly jwks_uri: string
}

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url")
export const randomString = (bytes = 32) => randomBytes(bytes).toString("base64url")
export const pkceChallenge = (verifier: string) => createHash("sha256").update(verifier).digest("base64url")

const TIMEOUT_MS = 8000
const getJson = async <T>(url: string): Promise<T> => {
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!res.ok) throw new Error(`${url}: ${res.status}`)
  return (await res.json()) as T
}

const CACHE_MS = 60 * 60_000
const cache = new Map<string, { at: number; value: unknown }>()
const cached = async <T>(key: string, load: () => Promise<T>, force = false): Promise<T> => {
  const hit = cache.get(key)
  if (!force && hit && Date.now() - hit.at < CACHE_MS) return hit.value as T
  const value = await load()
  cache.set(key, { at: Date.now(), value })
  return value
}

export const discover = (issuer: string) =>
  cached(`d:${issuer}`, async () => {
    const d = await getJson<Discovery>(`${issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`)
    if (!d.authorization_endpoint || !d.token_endpoint || !d.jwks_uri) throw new Error("incomplete discovery document")
    return d
  })

interface Jwk { kid?: string; kty: string; alg?: string; use?: string; n?: string; e?: string }

/** Where the user is sent to approve the sign-in. */
export const authorizationUrl = (d: Discovery, o: {
  clientId: string; redirectUri: string; state: string; nonce: string; verifier: string; formPost: boolean
}) => {
  const u = new URL(d.authorization_endpoint)
  u.searchParams.set("response_type", "code")
  u.searchParams.set("client_id", o.clientId)
  u.searchParams.set("redirect_uri", o.redirectUri)
  u.searchParams.set("scope", "openid email")
  u.searchParams.set("state", o.state)
  u.searchParams.set("nonce", o.nonce)
  u.searchParams.set("code_challenge", pkceChallenge(o.verifier))
  u.searchParams.set("code_challenge_method", "S256")
  // Apple only returns the email when it's posted back to us.
  if (o.formPost) u.searchParams.set("response_mode", "form_post")
  return u.toString()
}

/** Apple wants a short-lived JWT signed with the developer's key as the client secret. */
export const appleClientSecret = (o: { teamId: string; keyId: string; clientId: string; privateKey: string; audience: string }, now = Date.now()) => {
  const iat = Math.floor(now / 1000)
  const head = b64url(JSON.stringify({ alg: "ES256", kid: o.keyId, typ: "JWT" }))
  const body = b64url(JSON.stringify({ iss: o.teamId, iat, exp: iat + 300, aud: o.audience, sub: o.clientId }))
  const sig = sign("sha256", Buffer.from(`${head}.${body}`), { key: o.privateKey.replace(/\\n/g, "\n"), dsaEncoding: "ieee-p1363" })
  return `${head}.${body}.${b64url(sig)}`
}

/** Trade the one-time code for tokens. Returns the ID token. */
export const exchangeCode = async (d: Discovery, o: {
  clientId: string; clientSecret: string; code: string; redirectUri: string; verifier: string
}): Promise<string> => {
  const res = await fetch(d.token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "authorization_code", code: o.code, redirect_uri: o.redirectUri,
      client_id: o.clientId, client_secret: o.clientSecret, code_verifier: o.verifier
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS)
  })
  if (!res.ok) throw new Error(`token endpoint: ${res.status}`)
  const json = (await res.json()) as { id_token?: string }
  if (!json.id_token) throw new Error("no id_token in token response")
  return json.id_token
}

export class IdTokenError extends Error {}

const parseJson = (part: string) => {
  try {
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>
  } catch {
    throw new IdTokenError("malformed token")
  }
}

/**
 * Check an ID token: RS256 signature against the provider's keys, issuer, audience, expiry and
 * the nonce we sent. Only RS256 is accepted (what Google and Apple use), so a token claiming
 * `none` or a symmetric algorithm is refused. Returns the verified email.
 */
export const verifyIdToken = async (token: string, o: {
  issuer: string; audience: string; nonce: string; jwksUri: string; now?: number
}): Promise<{ email: string; subject: string }> => {
  const parts = token.split(".")
  if (parts.length !== 3) throw new IdTokenError("malformed token")
  const header = parseJson(parts[0]!)
  const claims = parseJson(parts[1]!)
  if (header.alg !== "RS256") throw new IdTokenError("unsupported algorithm")

  const findKey = async (force: boolean) =>
    (await cached(`k:${o.jwksUri}`, () => getJson<{ keys: Array<Jwk> }>(o.jwksUri), force)).keys.find((k) => k.kid === header.kid && k.kty === "RSA")
  // An unknown key id may just mean the provider rotated its keys: look once more.
  const jwk = (await findKey(false)) ?? (await findKey(true))
  if (!jwk) throw new IdTokenError("unknown signing key")
  const ok = verify("sha256", Buffer.from(`${parts[0]}.${parts[1]}`), createPublicKey({ key: jwk as never, format: "jwk" }), Buffer.from(parts[2]!, "base64url"))
  if (!ok) throw new IdTokenError("bad signature")

  const now = Math.floor((o.now ?? Date.now()) / 1000)
  if (claims.iss !== o.issuer) throw new IdTokenError("wrong issuer")
  const aud = claims.aud
  if (!(aud === o.audience || (Array.isArray(aud) && aud.includes(o.audience)))) throw new IdTokenError("wrong audience")
  if (typeof claims.exp !== "number" || claims.exp + 60 < now) throw new IdTokenError("expired")
  if (typeof claims.nbf === "number" && claims.nbf - 60 > now) throw new IdTokenError("not yet valid")
  if (claims.nonce !== o.nonce) throw new IdTokenError("wrong nonce")
  if (typeof claims.sub !== "string" || claims.sub === "") throw new IdTokenError("no subject")
  // Accounts are matched by email, so only an email the provider says it has verified counts.
  if (typeof claims.email !== "string" || claims.email === "") throw new IdTokenError("no email")
  if (claims.email_verified !== true && claims.email_verified !== "true") throw new IdTokenError("unverified email")
  return { email: claims.email, subject: claims.sub }
}
