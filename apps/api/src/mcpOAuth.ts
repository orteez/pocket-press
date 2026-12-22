import { SESSION_COOKIE, type User } from "@pocketpress/schema"
import { Config, Effect, Option } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { createHmac, timingSafeEqual } from "node:crypto"
import { Accounts } from "./Accounts.ts"
import { originOf } from "./auth.ts"
import { ClientRefused, type ClientDocument, type Fetched, fetchDocument, isLoopback, makeClientDirectory, parseClientId, redirectAllowed } from "./clientMetadata.ts"
import { ACCESS_SECONDS, ALL_SCOPES, type AssistantScope, type Consent, type Issued, MAX_CONNECTIONS } from "./Connections.ts"
import { consentPage, problemPage } from "./consentPage.ts"
import { blockedFor, makeClientIp, record, SlidingWindow, type Rule } from "./limits.ts"
import { Mailer } from "./Mailer.ts"
import { PostStore } from "./PostStore.ts"

/**
 * OAuth for assistants: this server is both the thing being accessed (`/mcp`) and the one that lets
 * apps in. It follows the MCP authorization specification of 2026-07-28; docs/decisions.md (OAuth for
 * assistants) records where that differs from docs/adr/0009-mcp-oauth.md, and why.
 * Not to be confused with oauth.ts, which signs people in with Google and Apple.
 */

/** Per 15 minutes. An app's servers call the last two for all of its users from a few addresses, so those are roomy. */
export const OAUTH_LIMITS = {
  windowMs: 15 * 60_000,
  /** Opening or answering the consent page, from one address. */
  authorize: 120,
  /** Documents we fetch: for one account, and for everyone. Only signed-in people can cause any. */
  fetches: 20, fetchesTotal: 300,
  metadata: 1200, token: 1200, tokenFailures: 200
}
const CONSENT_MS = 10 * 60_000
const MAX_QUERY = 8_000

/**
 * The address this server vouches for: PUBLIC_URL, over https (or on this machine). Without it, the
 * request's own Host header would do, but anyone can write that, so it is believed only in test mode
 * (no database, no email service), like passkeys. Undefined: OAuth is off, and only `ppat_` tokens work.
 */
export const makeAssistantOrigin = Effect.gen(function* () {
  const publicUrl = yield* Config.option(Config.String("PUBLIC_URL"))
  const testMode = (yield* Mailer).kind === "log" && (yield* PostStore).kind === "memory"
  return Effect.gen(function* () {
    if (Option.isNone(publicUrl) && !testMode) return undefined
    const url = URL.parse(originOf(yield* HttpServerRequest.HttpServerRequest, publicUrl))
    if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) return undefined
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    return url.protocol === "https:" || local || Option.isNone(publicUrl) ? url.origin : undefined
  })
})
/** What a token is for. Tokens carry it, and `/mcp` accepts only its own. */
export const resourceOf = (origin: string) => `${origin}/mcp`
export const SCOPE_TEXT = ALL_SCOPES.join(" ")
export const resourceMetadataUrl = (origin: string) => `${origin}/.well-known/oauth-protected-resource/mcp`

/** The scopes asked for. None named means all of them; ones we don't know are ignored. Undefined when none are ours. */
const parseScopes = (raw: string | null): ReadonlyArray<AssistantScope> | undefined => {
  if (!raw?.trim()) return ALL_SCOPES
  const asked = raw.split(" ")
  return asked.includes("suggest") ? ALL_SCOPES : asked.includes("read") ? ["read"] : undefined
}
const sameResource = (asked: string, resource: string) => !asked.includes("#") && URL.parse(asked)?.href === new URL(resource).href
const repeated = (params: URLSearchParams, except: string) => [...new Set(params.keys())].some((k) => k !== except && params.getAll(k).length > 1)

/** Add to an address without rewriting what's there. */
const withParams = (uri: string, params: Record<string, string | undefined>) => {
  const extra = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => e[1] !== undefined))
  return `${uri}${uri.includes("?") ? "&" : "?"}${extra}`
}

/** What the page showed, carried through the form and signed, so the answer can only be to that page. */
interface Asked extends Omit<Consent, "scopes"> { readonly scopes: ReadonlyArray<AssistantScope>; readonly state?: string; readonly issuer: string; readonly expiresAt: number }
/**
 * Signed with the writer's own session token, which no other site can read and no other session has.
 * So nothing has to be stored, and another site can't answer for them: the session cookie alone isn't consent.
 */
const sign = (session: string, request: string) => createHmac("sha256", session).update(`pocketpress connect v1\n${request}`).digest("base64url")
const signedBy = (session: string, request: string, proof: string) => {
  const expected = Buffer.from(sign(session, request)), actual = Buffer.from(proof)
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: { "cache-control": "no-store", ...headers } })
const tokenError = (error: string, description: string, status = 400, headers: Record<string, string> = {}) =>
  json({ error, error_description: description }, status, headers)
const NOT_HERE = { error: "not_found" }
const slowDown = (wait: number) => tokenError("temporarily_unavailable", `Too many requests. Try again in ${wait} seconds.`, 429, { "retry-after": String(wait) })

export const mcpOAuthRoutesWith = (fetcher: (clientId: string) => Promise<Fetched>) => HttpRouter.use(Effect.fnUntraced(function* (router) {
  const accounts = yield* Accounts
  const { connections } = accounts
  const origin = yield* makeAssistantOrigin
  const clientIp = yield* makeClientIp
  const directory = makeClientDirectory(fetcher)
  const windows = {
    authorize: new SlidingWindow(OAUTH_LIMITS.windowMs), fetches: new SlidingWindow(OAUTH_LIMITS.windowMs),
    metadata: new SlidingWindow(OAUTH_LIMITS.windowMs), token: new SlidingWindow(OAUTH_LIMITS.windowMs), tokenFailures: new SlidingWindow(OAUTH_LIMITS.windowMs)
  }
  /** Count it, or say how many seconds to wait. */
  const take = (rules: ReadonlyArray<Rule>) => {
    const now = Date.now()
    const wait = blockedFor(rules, now)
    if (wait === undefined) record(rules, now)
    return wait === undefined ? undefined : Math.max(1, wait)
  }

  // ---- Finding us ----
  const document = (make: (origin: string) => unknown) => Effect.gen(function* () {
    const wait = take([{ limiter: windows.metadata, key: yield* clientIp, max: OAUTH_LIMITS.metadata }])
    if (wait !== undefined) return slowDown(wait)
    const at = yield* origin
    return at === undefined ? json(NOT_HERE, 404) : json(make(at))
  })
  const resource = document((at) => ({
    resource: resourceOf(at), authorization_servers: [at], scopes_supported: ALL_SCOPES, bearer_methods_supported: ["header"], resource_name: "PocketPress"
  }))
  yield* router.add("GET", "/.well-known/oauth-protected-resource", resource)
  yield* router.add("GET", "/.well-known/oauth-protected-resource/mcp", resource)
  yield* router.add("GET", "/.well-known/oauth-authorization-server", document((at) => ({
    issuer: at, authorization_endpoint: `${at}/oauth/authorize`, token_endpoint: `${at}/oauth/token`, scopes_supported: ALL_SCOPES,
    response_types_supported: ["code"], response_modes_supported: ["query"], grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["none"], code_challenge_methods_supported: ["S256"],
    client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true
  })))

  // ---- The consent page ----
  /** The signed-in writer, or the page that says why they can't connect an app right now. */
  const writer = Effect.fnUntraced(function* (session: string | undefined) {
    const user = session ? yield* accounts.session(session) : Option.none<User>()
    if (Option.isNone(user)) return { user: undefined, problem: undefined }
    const stop = (title: string, message: string, status: number) => ({ user: undefined, problem: problemPage({ title, message, status }) })
    if (user.value.ghost) return stop("Not in god mode", `You're viewing ${user.value.email} in read-only god mode. Exit to connect an app to your own account.`, 403)
    if (!(yield* accounts.settings(user.value)).ai) return stop("AI is switched off", "Assistants can't connect while AI is off. You can switch it on in Settings, then start again from the app.", 403)
    if ((yield* connections.list(user.value)).length >= MAX_CONNECTIONS) return stop("Too many apps connected", `You can have up to ${MAX_CONNECTIONS} apps connected. Disconnect one in Assistants, then start again from the app.`, 409)
    return { user: user.value, problem: undefined }
  })
  const tooMany = (wait: number) => HttpServerResponse.setHeader(problemPage({ title: "Too many tries", message: "Please try again in a few minutes.", status: 429 }), "retry-after", String(wait))
  const unavailable = problemPage({ title: "Apps can't connect here", message: "This server isn't set up for connecting apps this way. You can still connect one with an access token from Assistants.", status: 404 })
  const authorizeRule = Effect.map(clientIp, (ip): ReadonlyArray<Rule> => [{ limiter: windows.authorize, key: ip, max: OAUTH_LIMITS.authorize }])

  yield* router.add("GET", "/oauth/authorize", Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const wait = take(yield* authorizeRule)
    if (wait !== undefined) return tooMany(wait)
    const issuer = yield* origin
    if (issuer === undefined) return unavailable
    const query = URL.parse(request.url, "http://x")?.search.slice(1) ?? ""
    const params = new URLSearchParams(query)
    /** Problems before the app and its return address are known to match: nothing here may link to them. */
    const broken = (message: string, status = 400) => problemPage({ title: "This app can't connect", message, status })
    if (query.length > MAX_QUERY || repeated(params, "resource")) return broken("The app sent a request we can't read. Start again from the app.")
    const clientId = params.get("client_id") ?? ""
    const client = parseClientId(clientId)
    if (!client || client.hostname === new URL(issuer).hostname) {
      return broken("The app didn't say who it is in a way we understand. It may need an access token instead: you can make one in Assistants.")
    }
    const session = request.cookies[SESSION_COOKIE]
    const { user, problem } = yield* writer(session)
    if (problem) return problem
    // Signing in comes before fetching anything, so a stranger can't make this server open addresses. The app brings them back here.
    if (!user || !session) return HttpServerResponse.redirect(`/?connect=${encodeURIComponent(query)}`, { status: 303, headers: { "cache-control": "no-store" } })

    let known = directory.cached(clientId)
    if (!known) {
      const slow = take([{ limiter: windows.fetches, key: user.userId, max: OAUTH_LIMITS.fetches }, { limiter: windows.fetches, key: "all", max: OAUTH_LIMITS.fetchesTotal }])
      if (slow !== undefined) return tooMany(slow)
      const found: ClientDocument | ClientRefused = yield* Effect.promise(() => directory.fetch(clientId).catch((e: unknown) => (e instanceof ClientRefused ? e : new ClientRefused("we couldn't read about it just now", true))))
      if (found instanceof ClientRefused) {
        return broken(`We looked up ${client.hostname}, but ${found.message}.${found.transient ? " Try again in a moment." : ""}`, found.transient ? 503 : 400)
      }
      known = found
    }
    const redirectUri = params.get("redirect_uri") ?? ""
    if (!redirectAllowed(known.redirectUris, redirectUri)) return broken(`${client.hostname} asked us to send you somewhere it hasn't registered, so we stopped.`)

    // From here the app is who it says and gets told, but by a link the writer presses.
    const state = params.get("state") ?? undefined
    const tell = (error: string, message: string) =>
      problemPage({ title: "This app can't connect", message, status: 400, back: { url: withParams(redirectUri, { error, state, iss: issuer }), host: new URL(redirectUri).host } })
    if (params.get("response_type") !== "code") return tell("unsupported_response_type", "The app asked to connect in a way we don't support.")
    const challenge = params.get("code_challenge") ?? ""
    if (params.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return tell("invalid_request", "The app left out a safety check (PKCE) that we require.")
    const resource = resourceOf(issuer)
    if (!params.getAll("resource").every((r) => sameResource(r, resource))) return tell("invalid_target", "The app asked for access to a different address than this one.")
    const scopes = parseScopes(params.get("scope"))
    if (!scopes) return tell("invalid_scope", "The app asked for permissions that don't exist here.")

    const asked: Asked = {
      clientId, clientName: known.name, redirectUri, challenge, scopes, resource, refresh: known.refresh, issuer, expiresAt: Date.now() + CONSENT_MS, ...(state === undefined ? {} : { state })
    }
    const signed = Buffer.from(JSON.stringify(asked)).toString("base64url")
    return consentPage({
      email: user.email, name: known.name, clientHost: client.hostname, redirectUri, loopback: isLoopback(redirectUri), scopes, request: signed, proof: sign(session, signed)
    })
  }))

  yield* router.add("POST", "/oauth/authorize", Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const wait = take(yield* authorizeRule)
    if (wait !== undefined) return tooMany(wait)
    if ((yield* origin) === undefined) return unavailable
    const form = new URLSearchParams(yield* request.text.pipe(Effect.orElseSucceed(() => "")))
    const session = request.cookies[SESSION_COOKIE]
    const stale = problemPage({ title: "That didn't work", message: "This page is out of date, or you've signed out since. Start again from the app.", status: 400 })
    const { user, problem } = yield* writer(session)
    if (problem) return problem
    const signed = form.get("request") ?? ""
    if (!user || !session || !signedBy(session, signed, form.get("proof") ?? "")) return stale
    const asked = JSON.parse(Buffer.from(signed, "base64url").toString("utf8")) as Asked // ours: the signature says so
    if (asked.expiresAt <= Date.now()) return stale
    const back = (params: Record<string, string>) =>
      HttpServerResponse.redirect(withParams(asked.redirectUri, { ...params, state: asked.state, iss: asked.issuer }), { status: 303, headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" } })
    const decision = form.get("decision")
    if (decision === "deny") return back({ error: "access_denied" })
    if (decision !== "allow" && decision !== "read") return stale
    const { clientId, clientName, redirectUri, challenge, resource, refresh } = asked
    const code = yield* connections.createCode(user, { clientId, clientName, redirectUri, challenge, resource, refresh, scopes: decision === "read" ? ["read"] : asked.scopes })
    return back({ code })
  }))

  // ---- Codes and refresh tokens for access tokens ----
  yield* router.add("POST", "/oauth/token", Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const ip = yield* clientIp
    const failures = [{ limiter: windows.tokenFailures, key: ip, max: OAUTH_LIMITS.tokenFailures }]
    const wait = blockedFor(failures, Date.now()) ?? take([{ limiter: windows.token, key: ip, max: OAUTH_LIMITS.token }])
    if (wait !== undefined) return slowDown(Math.max(1, wait))
    const refuse = (error: string, description: string, status?: number, headers?: Record<string, string>) => {
      record(failures, Date.now())
      return tokenError(error, description, status, headers)
    }
    const issuer = yield* origin
    if (issuer === undefined) return json(NOT_HERE, 404)
    if (!/^application\/x-www-form-urlencoded\s*(;|$)/i.test(request.headers["content-type"] ?? "")) return refuse("invalid_request", "Send the parameters as application/x-www-form-urlencoded.")
    const params = new URLSearchParams(yield* request.text.pipe(Effect.orElseSucceed(() => "")))
    if (repeated(params, "resource")) return refuse("invalid_request", "A parameter was sent more than once.")
    // Apps are known by their address alone, so credentials mean the app thinks it is talking to someone else.
    if (request.headers.authorization !== undefined) return refuse("invalid_client", "This server takes no client credentials.", 401, { "www-authenticate": 'Basic realm="pocketpress"' })
    if (params.has("client_secret") || params.has("client_assertion")) return refuse("invalid_client", "This server takes no client credentials.", 401)
    const grant = params.get("grant_type"), clientId = params.get("client_id")
    if (!grant) return refuse("invalid_request", "grant_type is missing.")
    if (grant !== "authorization_code" && grant !== "refresh_token") return refuse("unsupported_grant_type", "Use authorization_code or refresh_token.")
    if (!clientId) return refuse("invalid_request", "client_id is missing.")
    if (!params.getAll("resource").every((r) => sameResource(r, resourceOf(issuer)))) return refuse("invalid_target", "Tokens from this server are only for its own /mcp address.")

    let tokens: Option.Option<Issued>
    if (grant === "authorization_code") {
      const code = params.get("code"), verifier = params.get("code_verifier")
      if (!code || !verifier) return refuse("invalid_request", "code and code_verifier are required.")
      tokens = yield* connections.exchange({ code, clientId, verifier, redirectUri: params.get("redirect_uri") ?? undefined })
    } else {
      const token = params.get("refresh_token")
      if (!token) return refuse("invalid_request", "refresh_token is missing.")
      const scopes = params.get("scope") ? parseScopes(params.get("scope")) : undefined
      if (params.get("scope") && !scopes) return refuse("invalid_scope", "Unknown scope.")
      tokens = yield* connections.refresh(token, clientId, scopes)
    }
    // One answer for every reason, so it can't be used to learn which part was right.
    if (Option.isNone(tokens)) return refuse("invalid_grant", "The code or token is not valid, has expired, or was already used.")
    const { accessToken, refreshToken, scopes } = tokens.value
    return json({ access_token: accessToken, token_type: "Bearer", expires_in: ACCESS_SECONDS, ...(refreshToken ? { refresh_token: refreshToken } : {}), scope: scopes.join(" ") }, 200, { pragma: "no-cache" })
  }))
}))

/** The metadata documents, the consent page and the token endpoint. Needs Accounts, PostStore and a Mailer. */
export const McpOAuthRoutes = mcpOAuthRoutesWith((clientId) => fetchDocument(clientId))
