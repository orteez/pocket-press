import { CurrentUser, InvalidCredentials, PasskeyRefused, PocketPressApi } from "@pocketpress/schema"
import { Config, Effect, Option } from "effect"
import { HttpServerRequest } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import { Accounts, rateLimited, record, forget } from "./Accounts.ts"
import { originOf, parseAllowlist, setSessionCookie } from "./auth.ts"
import { makeAccountMail } from "./accountMail.ts"
import { makeClientIp, SlidingWindow } from "./limits.ts"
import { Mailer } from "./Mailer.ts"
import { PostStore } from "./PostStore.ts"
import { canonicalId, checkAssertion, checkNewCredential, DUMMY_PUBLIC_KEY, fromBase64Url, readClientData, relyingPartyOf } from "./webauthn.ts"

/**
 * Per 15 minutes. `starts`: challenges for one address (sign-in) or one account (adding), each a stored row;
 * `total` is a ceiling only an attack from many addresses reaches. `failures`: sign-ins from one address
 * that didn't check out. Kept apart from the password and link limits, so neither can use up the other.
 */
export const PASSKEY_LIMITS = { windowMs: 15 * 60_000, starts: 60, total: 3000, failures: 40 }

/**
 * The site passkeys belong to. PUBLIC_URL when set. Without it the address a request came in on would
 * do, but anyone can write that Host header: it is believed only in test mode (no database, no email
 * service). A real server without PUBLIC_URL has no passkeys.
 */
export const makeRelyingParty = Effect.gen(function* () {
  const publicUrl = yield* Config.option(Config.String("PUBLIC_URL"))
  const testMode = (yield* Mailer).kind === "log" && (yield* PostStore).kind === "memory"
  return Effect.gen(function* () {
    if (Option.isNone(publicUrl) && !testMode) return undefined
    return relyingPartyOf(originOf(yield* HttpServerRequest.HttpServerRequest, publicUrl))
  })
})

const OFF = "Passkeys aren't available on this server."
/** One answer for every failure, so it never says whether a passkey or an account exists. */
const FAILED = "That passkey didn't work. Try again, or sign in another way."

export const PasskeysHandlers = HttpApiBuilder.group(
  PocketPressApi,
  "passkeys",
  Effect.fn(function* (handlers) {
    const accounts = yield* Accounts
    const mail = yield* makeAccountMail
    const relyingParty = yield* makeRelyingParty
    const allowed = parseAllowlist(yield* Config.String("SIGN_IN_ALLOWLIST").pipe(Config.withDefault("")))
    const clientIp = yield* makeClientIp
    const starts = new SlidingWindow(PASSKEY_LIMITS.windowMs)
    const failures = new SlidingWindow(PASSKEY_LIMITS.windowMs)
    /** Count a request for a challenge, or refuse it. */
    const start = Effect.fnUntraced(function* (key: string) {
      const rp = yield* relyingParty
      if (!rp) return yield* new PasskeyRefused({ message: OFF })
      const rules = [{ limiter: starts, key, max: PASSKEY_LIMITS.starts }, { limiter: starts, key: "all", max: PASSKEY_LIMITS.total }]
      const now = Date.now()
      const limited = rateLimited(rules, now)
      if (limited) return yield* limited
      record(rules, now)
      return rp
    })

    return handlers.handleAll({
      list: () =>
        Effect.gen(function* () {
          return (yield* accounts.listPasskeys(yield* CurrentUser)).map(({ credentialId: _, ...passkey }) => passkey)
        }),
      addOptions: () =>
        Effect.gen(function* () {
          const user = yield* CurrentUser
          const { rpId } = yield* start(`u|${user.userId}`)
          const mine = yield* accounts.listPasskeys(user)
          return { challenge: yield* accounts.createPasskeyChallenge(user), rpId, userId: user.userId, exclude: mine.map((p) => p.credentialId) }
        }),
      add: ({ payload }) =>
        Effect.gen(function* () {
          const user = yield* CurrentUser
          const rp = yield* relyingParty
          if (!rp) return yield* new PasskeyRefused({ message: OFF })
          const challenge = readClientData(payload.clientDataJSON)?.challenge ?? ""
          const fresh = yield* accounts.takePasskeyChallenge(challenge, user)
          const checked = checkNewCredential(payload, challenge, rp)
          if (!fresh || !checked.ok) {
            yield* Effect.logDebug(`Passkey not added: ${checked.ok ? "stale challenge" : checked.reason}`)
            return yield* new PasskeyRefused({ message: "That passkey couldn't be added. Try again." })
          }
          const added = yield* accounts.addPasskey(user, { name: payload.name, credentialId: checked.id, publicKey: checked.publicKey, signCount: checked.signCount })
          yield* mail.notice(user.email, "passkey_added")
          return added
        }),
      remove: ({ params }) => Effect.gen(function* () { yield* accounts.removePasskey(yield* CurrentUser, params.passkeyId) }),

      signInOptions: () =>
        Effect.gen(function* () {
          const { rpId } = yield* start(`i|${yield* clientIp}`)
          return { challenge: yield* accounts.createPasskeyChallenge(), rpId }
        }),
      signIn: Effect.fn(function* ({ payload }) {
        const failed = new InvalidCredentials({ message: FAILED })
        const rules = [{ limiter: failures, key: yield* clientIp, max: PASSKEY_LIMITS.failures }]
        const now = Date.now()
        const limited = rateLimited(rules, now)
        if (limited) return yield* limited
        // Counted before the check, so parallel tries can't all slip under the limit.
        record(rules, now)
        const rp = yield* relyingParty
        if (!rp) return yield* failed
        const challenge = readClientData(payload.clientDataJSON)?.challenge ?? ""
        // Used up whatever happens next: one try per challenge.
        const fresh = yield* accounts.takePasskeyChallenge(challenge)
        const found = Option.getOrUndefined(yield* accounts.findPasskey(canonicalId(payload.id)))
        const checked = checkAssertion(payload, challenge, found?.publicKey ?? DUMMY_PUBLIC_KEY, rp)
        const reason = !fresh ? "stale challenge" : !checked.ok ? checked.reason : !found ? "unknown passkey"
          // The device also says whose passkey it is.
          : fromBase64Url(payload.userHandle).toString("utf8") !== found.user.userId ? "someone else's passkey"
          // Same gate as every other way in: someone taken off the allowlist can't use an old passkey.
          : !allowed(found.user.email) ? "not on the allowlist" : undefined
        const started = reason === undefined && checked.ok && found ? yield* accounts.signInWithPasskey(found.credentialId, checked.signCount) : Option.none()
        if (Option.isNone(started)) {
          yield* Effect.logDebug(`Passkey sign-in refused: ${reason ?? "removed, or its counter went back"}`)
          return yield* failed
        }
        forget(rules)
        yield* setSessionCookie(started.value.session)
        return started.value.user
      })
    })
  })
)
