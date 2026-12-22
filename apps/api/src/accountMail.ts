import { Config, Effect, Option } from "effect"
import { MailStore } from "./MailStore.ts"
import { Mailer, type AccountNotice } from "./Mailer.ts"

/**
 * Which account mail goes out. Everything here respects addresses that bounced or complained, and
 * nothing here makes the caller wait: how long a request takes must not say who is mailed.
 */
export const makeAccountMail = Effect.gen(function* () {
  const mailer = yield* Mailer
  const store = yield* MailStore
  /** The app's own address. Email can't be on without PUBLIC_URL (see auth.ts), so a request's Host header is never used. */
  const home = `${Option.getOrElse(yield* Config.option(Config.String("PUBLIC_URL")), () => "").replace(/\/+$/, "")}/`
  /** A store that can't answer must not stop someone signing in. */
  const blockOf = (email: string) => store.blockOf(email).pipe(Effect.catchCause(() => Effect.succeed(Option.none())))
  const reachable = (email: string) => Effect.map(blockOf(email), Option.isNone)
  return {
    /** The one kind of mail a bounced address still gets: its owner asked, so try it again from scratch. */
    signInLink: (email: string, url: string, setsPassword: boolean): Effect.Effect<void> => {
      const send = mailer.sendSignInLink(email, url, { setsPassword })
      if (mailer.kind === "log") return send
      return Effect.asVoid(Effect.forkDetach(Effect.gen(function* () {
        const block = yield* blockOf(email)
        // Postmark drops mail to the address too until it's told otherwise. If that fails, the bounce stays noted and the next link tries again.
        if (Option.isSome(block) && block.value.reason === "bounce" && (yield* mailer.reactivate(email))) {
          yield* store.clearBounce(email).pipe(Effect.catchCause(() => Effect.void))
        }
        yield* send
      })))
    },
    /** Whether the invitation is on its way. */
    invitation: Effect.fn(function* (email: string) {
      if (mailer.kind === "log" || !(yield* reachable(email))) return false
      yield* mailer.sendInvitation(email, home)
      return true
    }),
    notice: (email: string, notice: AccountNotice): Effect.Effect<void> =>
      mailer.kind === "log" ? Effect.void : Effect.asVoid(Effect.forkDetach(Effect.gen(function* () {
        if (yield* reachable(email)) yield* mailer.sendNotice(email, notice, home)
      })))
  }
})
