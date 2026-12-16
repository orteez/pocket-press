import { type SignUpMode } from "@pocketpress/schema"
import { Config, Context, Effect, Layer, Option } from "effect"
import { Accounts, normalizeEmail } from "./Accounts.ts"

export interface SignUpsShape {
  readonly mode: SignUpMode
  readonly isAdmin: (email: string) => boolean
  /** The owner (SUPER_ADMIN_EMAILS): admin, plus god mode. */
  readonly isOwner: (email: string) => boolean
  /** May this email get a session? Anyone with an account, an admin, or (by mode) anyone / someone invited. */
  readonly canJoin: (email: string) => Effect.Effect<boolean>
}

export const SIGNUP_NOT_ALLOWED = "PocketPress is by invitation right now. Ask for an invite, then sign in with the email you were invited at."

/**
 * Who may create an account. SIGNUPS: `open`, `invite` or `closed`. Unset: `invite` when a database
 * is configured (a real deployment), `open` in test mode. ADMIN_EMAILS (comma-separated) can always
 * sign in, and are the people who send invites.
 */
export class SignUps extends Context.Service<SignUps, SignUpsShape>()("pocketpress/SignUps") {
  static readonly layer = Layer.effect(
    SignUps,
    Effect.gen(function* () {
      const accounts = yield* Accounts
      const hasDatabase = Option.isSome(yield* Config.option(Config.String("DATABASE_URL")))
      const raw = (yield* Config.String("SIGNUPS").pipe(Config.withDefault(""))).trim().toLowerCase()
      if (raw !== "" && raw !== "open" && raw !== "invite" && raw !== "closed") {
        return yield* Effect.die(new Error(`SIGNUPS must be open, invite or closed (got "${raw}").`))
      }
      const mode: SignUpMode = raw === "" ? (hasDatabase ? "invite" : "open") : raw
      const admins = new Set((yield* Config.String("ADMIN_EMAILS").pipe(Config.withDefault(""))).split(",").map(normalizeEmail).filter(Boolean))
      if (mode !== "open" && admins.size === 0) {
        yield* Effect.logWarning(`SIGNUPS is "${mode}" but ADMIN_EMAILS is empty: nobody can create an account. Set ADMIN_EMAILS to your own email.`)
      } else {
        yield* Effect.logInfo(`Sign-ups: ${mode}; ${admins.size} admin(s)`)
      }
      const owners = new Set((yield* Config.String("SUPER_ADMIN_EMAILS").pipe(Config.withDefault(""))).split(",").map(normalizeEmail).filter(Boolean))
      if (owners.size > 0) yield* Effect.logInfo(`God mode: ${owners.size} owner(s)`)
      const isOwner = (email: string) => owners.has(normalizeEmail(email))
      const isAdmin = (email: string) => admins.has(normalizeEmail(email)) || isOwner(email)
      return SignUps.of({
        mode,
        isAdmin,
        isOwner,
        canJoin: (rawEmail) =>
          Effect.gen(function* () {
            const email = normalizeEmail(rawEmail)
            if (isAdmin(email) || mode === "open" || (yield* accounts.userExists(email))) return true
            return mode === "invite" && (yield* accounts.hasOpenInvite(email))
          })
      })
    })
  )
}
