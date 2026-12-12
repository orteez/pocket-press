import { Context, Effect, Layer } from "effect"

export interface MailerShape {
  /**
   * "log": no email service. Sign-in links go to the server log and back to the browser that
   * asked, so anyone who can reach the server can sign in as anyone. Testing only.
   */
  readonly kind: "log" | "email"
  readonly sendSignInLink: (email: string, url: string) => Effect.Effect<void>
}

/** How sign-in links reach people. An email provider (Postmark, SES) plugs in here later. */
export class Mailer extends Context.Service<Mailer, MailerShape>()("pocketpress/Mailer") {
  static readonly layerLog = Layer.succeed(Mailer, Mailer.of({
    kind: "log",
    sendSignInLink: (email, url) => Effect.logInfo(`Sign-in link for ${email}: ${url}`)
  }))

  static readonly layerFromEnv = Layer.unwrap(
    Effect.gen(function* () {
      yield* Effect.logWarning(
        "No email service configured: sign-in links are logged and shown in the browser that asks for them. Anyone who can reach this server can sign in as any email. Testing only; set SIGN_IN_ALLOWLIST to limit who can sign in."
      )
      return Mailer.layerLog
    })
  )
}
