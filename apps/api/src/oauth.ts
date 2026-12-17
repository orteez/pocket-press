import { SESSION_COOKIE } from "@pocketpress/schema"
import { Config, Effect, Option } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { Accounts, normalizeEmail, SESSION_MAX_AGE_SECONDS } from "./Accounts.ts"
import { originOf, parseAllowlist } from "./auth.ts"
import { SignUps } from "./signups.ts"
import { blockedFor, makeClientIp, record, SlidingWindow } from "./limits.ts"
import {
  appleClientSecret, authorizationUrl, discover, exchangeCode, IdTokenError, randomString, verifyIdToken, type ProviderId
} from "./oidc.ts"

/**
 * Sign in with Google or Apple. A provider is on when its credentials are set:
 *   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET
 *   APPLE_CLIENT_ID (the Services ID), APPLE_TEAM_ID, APPLE_KEY_ID, APPLE_PRIVATE_KEY (the .p8 text)
 * The redirect address to register with each is `<PUBLIC_URL>/api/auth/<provider>/callback`.
 * People are matched to accounts by their verified email, so signing in with Google and with an
 * emailed link as the same address reaches the same drafts. SIGN_IN_ALLOWLIST applies too.
 */
export interface Provider {
  readonly id: ProviderId
  readonly issuer: string
  readonly clientId: string
  readonly clientSecret: () => string
  /** Apple returns to us with a POST from another site, which needs a cross-site cookie. */
  readonly formPost: boolean
}

const STATE_TTL_MS = 10 * 60_000
const MAX_PENDING = 1000
const OAUTH_COOKIE = "pp_oauth"

const providersFromEnv = Effect.gen(function* () {
  const opt = (name: string) => Config.option(Config.String(name))
  const providers: Array<Provider> = []
  const [gId, gSecret, gIssuer] = [yield* opt("GOOGLE_CLIENT_ID"), yield* opt("GOOGLE_CLIENT_SECRET"), yield* opt("GOOGLE_ISSUER")]
  if (Option.isSome(gId) && Option.isSome(gSecret)) {
    providers.push({
      id: "google", issuer: Option.getOrElse(gIssuer, () => "https://accounts.google.com"), clientId: gId.value,
      clientSecret: () => gSecret.value, formPost: false
    })
  }
  const [aId, aTeam, aKey, aPem, aIssuer] = [
    yield* opt("APPLE_CLIENT_ID"), yield* opt("APPLE_TEAM_ID"), yield* opt("APPLE_KEY_ID"), yield* opt("APPLE_PRIVATE_KEY"), yield* opt("APPLE_ISSUER")
  ]
  if (Option.isSome(aId) && Option.isSome(aTeam) && Option.isSome(aKey) && Option.isSome(aPem)) {
    const issuer = Option.getOrElse(aIssuer, () => "https://appleid.apple.com")
    providers.push({
      id: "apple", issuer, clientId: aId.value, formPost: true,
      clientSecret: () => appleClientSecret({ teamId: aTeam.value, keyId: aKey.value, clientId: aId.value, privateKey: aPem.value, audience: issuer })
    })
  }
  return providers
})

/** Which providers are on, for the sign-in screen. */
export const enabledProviders = providersFromEnv.pipe(
  Effect.map((all) => all.map((p) => p.id)),
  Effect.orElseSucceed((): Array<ProviderId> => [])
)

type Failure = "cancelled" | "not_allowed" | "not_invited" | "unverified_email" | "failed"

export const OAuthRoutes = HttpRouter.use(Effect.fnUntraced(function* (router) {
  const providers = yield* providersFromEnv
  if (providers.length === 0) return
  const accounts = yield* Accounts
  const signUps = yield* SignUps
  const publicUrl = yield* Config.option(Config.String("PUBLIC_URL"))
  if (Option.isNone(publicUrl)) {
    return yield* Effect.die(new Error("PUBLIC_URL must be set when Google or Apple sign-in is on: it is the address registered with them."))
  }
  const allowed = parseAllowlist(yield* Config.String("SIGN_IN_ALLOWLIST").pipe(Config.withDefault("")))
  const clientIp = yield* makeClientIp
  /** Starting a sign-in costs a network round trip and a slot in `pending`; one address can't churn through them all. */
  const starts = new SlidingWindow(STATE_TTL_MS)
  const pending = new Map<string, { provider: ProviderId; nonce: string; verifier: string; expiresAt: number }>()
  const sweep = () => {
    const now = Date.now()
    for (const [k, v] of pending) if (v.expiresAt <= now) pending.delete(k)
    // Never let unfinished sign-ins pile up without bound.
    while (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value!)
  }

  const cookie = (name: string, value: string, o: { secure: boolean; sameSite: "Lax" | "None"; maxAge: number }) =>
    `${name}=${value}; Path=/; HttpOnly; SameSite=${o.sameSite}; Max-Age=${o.maxAge}${o.secure ? "; Secure" : ""}`

  for (const provider of providers) {
    const base = (request: HttpServerRequest.HttpServerRequest) => originOf(request, publicUrl)
    const redirectUri = (request: HttpServerRequest.HttpServerRequest) => `${base(request)}/api/auth/${provider.id}/callback`
    const secure = (request: HttpServerRequest.HttpServerRequest) => base(request).startsWith("https:")
    const back = (request: HttpServerRequest.HttpServerRequest, error?: Failure, extra?: string) =>
      HttpServerResponse.redirect(`${base(request)}/${error ? `?signin_error=${error}` : ""}`, {
        status: 303, headers: { "cache-control": "no-store", ...(extra ? { "set-cookie": extra } : {}) }
      })

    yield* router.add("GET", `/api/auth/${provider.id}/start`, Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const rules = [{ limiter: starts, key: yield* clientIp, max: 30 }]
      if (blockedFor(rules, Date.now()) !== undefined) return back(request, "failed")
      record(rules, Date.now())
      const d = yield* Effect.tryPromise(() => discover(provider.issuer)).pipe(Effect.option)
      if (Option.isNone(d)) return back(request, "failed")
      sweep()
      const state = randomString(), nonce = randomString(), verifier = randomString(48)
      pending.set(state, { provider: provider.id, nonce, verifier, expiresAt: Date.now() + STATE_TTL_MS })
      const url = authorizationUrl(d.value, { clientId: provider.clientId, redirectUri: redirectUri(request), state, nonce, verifier, formPost: provider.formPost })
      // The cookie ties the callback to this browser (a forged callback can't carry it).
      const sameSite = provider.formPost && secure(request) ? "None" : "Lax"
      return HttpServerResponse.redirect(url, {
        status: 303,
        headers: { "cache-control": "no-store", "set-cookie": cookie(OAUTH_COOKIE, state, { secure: secure(request), sameSite, maxAge: STATE_TTL_MS / 1000 }) }
      })
    }))

    const callback = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const params = request.method === "POST"
        ? new URLSearchParams(yield* request.text.pipe(Effect.orElseSucceed(() => "")))
        : new URL(request.url, "http://x").searchParams
      const state = params.get("state") ?? ""
      const entry = pending.get(state)
      pending.delete(state) // one try per state, whatever happens next
      if (!entry || entry.provider !== provider.id || entry.expiresAt < Date.now() || request.cookies[OAUTH_COOKIE] !== state) {
        return back(request, "failed")
      }
      if (params.get("error")) return back(request, params.get("error") === "access_denied" ? "cancelled" : "failed")
      const code = params.get("code")
      if (!code) return back(request, "failed")

      const email = yield* Effect.tryPromise(async () => {
        const d = await discover(provider.issuer)
        const idToken = await exchangeCode(d, { clientId: provider.clientId, clientSecret: provider.clientSecret(), code, redirectUri: redirectUri(request), verifier: entry.verifier })
        return (await verifyIdToken(idToken, { issuer: d.issuer, audience: provider.clientId, nonce: entry.nonce, jwksUri: d.jwks_uri })).email
      }).pipe(
        Effect.map((e) => normalizeEmail(e)),
        Effect.catch((err) => Effect.succeed(err instanceof IdTokenError || (err as { cause?: unknown }).cause instanceof IdTokenError
          ? ((err as { cause?: Error }).cause?.message ?? (err as Error).message) === "unverified email" ? ("unverified_email" as const) : ("failed" as const)
          : ("failed" as const)))
      )
      if (email === "unverified_email" || email === "failed") return back(request, email)
      if (!allowed(email)) return back(request, "not_allowed")
      if (!(yield* signUps.canJoin(email))) return back(request, "not_invited")

      const { session } = yield* accounts.signInVerified(email)
      // One Set-Cookie: the session. The one-time state cookie just expires by itself.
      return back(request, undefined, cookie(SESSION_COOKIE, session, { secure: secure(request), sameSite: "Lax", maxAge: SESSION_MAX_AGE_SECONDS }))
    })
    yield* router.add("GET", `/api/auth/${provider.id}/callback`, callback)
    yield* router.add("POST", `/api/auth/${provider.id}/callback`, callback)
  }
}))
