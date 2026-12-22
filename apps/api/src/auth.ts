import {
  Authentication, CurrentUser, EmailNotAllowed, GhostReadOnly, GhostRefused, InvalidCredentials, PocketPressApi, SESSION_COOKIE, SlowDown, Unauthorized
} from "@pocketpress/schema"
import { Config, Effect, Layer, Option, Redacted } from "effect"
import { HttpServerRequest } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import { Accounts, normalizeEmail, SESSION_MAX_AGE_SECONDS } from "./Accounts.ts"
import { makeAccountMail } from "./accountMail.ts"
import { makeClientIp } from "./limits.ts"
import { Mailer } from "./Mailer.ts"
import { readLimiter, writeLimiter } from "./rateLimit.ts"
import { SIGNUP_NOT_ALLOWED, SignUps } from "./signups.ts"

/** Hand the browser a session cookie (same settings wherever a session starts). */
export const setSessionCookie = Effect.fn(function* (session: string, maxAgeSeconds = SESSION_MAX_AGE_SECONDS) {
  const publicUrl = yield* Config.option(Config.String("PUBLIC_URL")).pipe(Effect.orDie)
  const request = yield* HttpServerRequest.HttpServerRequest
  const secure = originOf(request, publicUrl).startsWith("https:")
  yield* HttpApiBuilder.securitySetCookie(Authentication.security.session, session, {
    path: "/", httpOnly: true, sameSite: "lax", secure, maxAge: `${maxAgeSeconds} seconds`
  })
})

const GHOST_SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"])
const EXIT_PATHS = new Set(["/api/auth/ghost/exit", "/api/auth/sign-out"])

/** Session cookie -> CurrentUser, for every endpoint that needs a signed-in user. */
export const AuthenticationLive = Layer.effect(
  Authentication,
  Effect.gen(function* () {
    const accounts = yield* Accounts
    const writes = yield* writeLimiter
    const reads = yield* readLimiter
    return Authentication.of({
      session: Effect.fn(function* (httpEffect, { credential }) {
        const token = Redacted.value(credential)
        const user = token ? yield* accounts.session(token) : Option.none()
        if (Option.isNone(user)) return yield* new Unauthorized({ message: "Sign in to continue." })
        const request = yield* HttpServerRequest.HttpServerRequest
        const path = URL.parse(request.url, "http://x")?.pathname ?? ""
        // God mode looks, it doesn't touch: anything that could change the account is refused, except leaving.
        if (user.value.ghost?.readOnly) {
          if (!GHOST_SAFE_METHODS.has(request.method) && !EXIT_PATHS.has(path)) {
            return yield* new GhostReadOnly({ message: `You're viewing ${user.value.email} in read-only god mode. Exit to change anything.` })
          }
        }
        // Per account, so one person's script can't slow everyone else's writing down.
        // Leaving god mode and signing out are always allowed; ghost reads use the owner's own bucket so they can't trip the target's limits.
        if (!EXIT_PATHS.has(path)) {
          const key = user.value.ghost ? `ghost:${user.value.ghost.by}` : user.value.userId
          const wait = (request.method === "GET" || request.method === "HEAD" ? reads : writes).take(key)
          if (wait > 0) return yield* new SlowDown({ retryAfterSeconds: wait, message: "You're sending requests faster than we can keep up with. Give it a moment and it will carry on." })
        }
        return yield* Effect.provideService(httpEffect, CurrentUser, user.value)
      })
    })
  })
)

/**
 * SIGN_IN_ALLOWLIST: comma-separated emails and/or "@domain" entries. Unset: anyone may sign in.
 * Worth setting on any test deployment others can reach, since links are shown in the browser.
 */
export const parseAllowlist = (raw: string): ((email: string) => boolean) => {
  const entries = raw.split(",").map(normalizeEmail).filter(Boolean)
  if (entries.length === 0) return () => true
  return (email) => entries.some((e) => (e.startsWith("@") ? email.endsWith(e) : email === e))
}

/** Where links point. PUBLIC_URL when set; otherwise the address the request came in on. */
export const originOf = (request: HttpServerRequest.HttpServerRequest, publicUrl: Option.Option<string>) => {
  if (Option.isSome(publicUrl)) return publicUrl.value.replace(/\/+$/, "")
  const own = URL.parse(request.originalUrl)
  const proto = request.headers["x-forwarded-proto"]?.split(",")[0]?.trim() || own?.protocol.replace(":", "") || "http"
  const host = request.headers["x-forwarded-host"] ?? request.headers.host ?? own?.host ?? "localhost"
  return `${proto}://${host}`
}

export const AuthHandlers = HttpApiBuilder.group(
  PocketPressApi,
  "auth",
  Effect.fn(function* (handlers) {
    const accounts = yield* Accounts
    const mailer = yield* Mailer
    const mail = yield* makeAccountMail
    const signUps = yield* SignUps
    const publicUrl = yield* Config.option(Config.String("PUBLIC_URL"))
    // A sign-in link built from the request's Host header can be pointed anywhere by whoever
    // sends the request, and the link carries a working token. Only the test-mode log mailer
    // (which hands the link straight back to the same browser) may do that.
    if (mailer.kind === "email" && Option.isNone(publicUrl)) {
      return yield* Effect.die(new Error("PUBLIC_URL must be set when sign-in links are emailed, so links can't be pointed elsewhere with a forged Host header."))
    }
    const allowed = parseAllowlist(yield* Config.String("SIGN_IN_ALLOWLIST").pipe(Config.withDefault("")))
    const security = Authentication.security.session
    const clientIp = yield* makeClientIp

    const setSession = setSessionCookie
    /** Email a link that signs in (and, with a password, sets it): one path for sign-in links, new accounts and resets. */
    const sendLink = Effect.fn(function* (rawEmail: string, password?: string) {
      const email = normalizeEmail(rawEmail)
      // Before anything that depends on who is asking.
      yield* mailer.checkService
      if (!allowed(email)) return yield* new EmailNotAllowed({ message: "Sorry, we couldn't sign you in." })
      if (!(yield* signUps.canJoin(email))) {
        // With real email, say nothing either way (and send nothing), so this can't be used to find out who has an account.
        if (mailer.kind === "email") return {}
        return yield* new EmailNotAllowed({ message: SIGNUP_NOT_ALLOWED })
      }
      // A 429 only happens for addresses that can sign in, so with real email it must stay quiet too
      // (the person just doesn't get another message), or it would reveal who has an account.
      const asked = yield* accounts.createSignInToken(email, password, yield* clientIp).pipe(
        Effect.map(Option.some),
        Effect.catchTag("RateLimited", (limited) => (mailer.kind === "email" ? Effect.succeed(Option.none()) : Effect.fail(limited)))
      )
      if (Option.isNone(asked)) return {}
      const token = asked.value
      const request = yield* HttpServerRequest.HttpServerRequest
      const url = `${originOf(request, publicUrl)}/?signin=${encodeURIComponent(token)}${password === undefined ? "" : "&password=1"}`
      yield* mail.signInLink(email, url, password !== undefined)
      return mailer.kind === "log" ? { devLink: url } : {}
    })

    return handlers.handleAll({
      requestLink: Effect.fn(function* ({ payload }) {
        return yield* sendLink(payload.email)
      }),
      register: Effect.fn(function* ({ payload }) {
        return yield* sendLink(payload.email, payload.password)
      }),
      signInWithPassword: Effect.fn(function* ({ payload }) {
        // Same gate as links and Google/Apple: someone taken off the allowlist can't use an old password.
        if (!allowed(normalizeEmail(payload.email))) return yield* new InvalidCredentials({ message: "Wrong email or password." })
        const { user, session } = yield* accounts.signInWithPassword(payload.email, payload.password, yield* clientIp)
        yield* setSession(session)
        return user
      }),
      verify: Effect.fn(function* ({ payload }) {
        const { user, session, passwordChanged } = yield* accounts.signIn(payload.token, payload.password)
        if (passwordChanged) yield* mail.notice(user.email, "password_changed")
        yield* setSession(session)
        return user
      }),
      signOut: Effect.fn(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const session = request.cookies[SESSION_COOKIE]
        if (session) yield* accounts.endSession(session)
        yield* HttpApiBuilder.securitySetCookie(security, "", { path: "/", httpOnly: true, sameSite: "lax", maxAge: 0 })
      }),
      exitGhost: Effect.fn(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const session = request.cookies[SESSION_COOKIE]
        const back = session ? yield* accounts.exitGhost(session) : Option.none()
        if (Option.isNone(back)) return yield* new GhostRefused({ message: "This isn't a god-mode session." })
        const viewer = yield* CurrentUser
        yield* accounts.recordAudit({ actor: back.value.user.email, action: "ghost_exit", target: viewer.email })
        yield* setSession(back.value.session)
        return back.value.user
      }),
      me: () => Effect.gen(function* () { return yield* CurrentUser })
    })
  })
)
