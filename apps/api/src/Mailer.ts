import { SIGN_IN_LINK_MINUTES } from "@pocketpress/schema"
import { Config, Context, Effect, Layer, Option } from "effect"

export interface MailerShape {
  /**
   * "log": no email service. Sign-in links go to the server log and back to the browser that
   * asked, so anyone who can reach the server can sign in as anyone. Testing only.
   */
  readonly kind: "log" | "email"
  /**
   * Never fails: what the person is told must not depend on whether the email went out, or it
   * would reveal who has an account. `setsPassword`: the link finishes creating or resetting one.
   */
  readonly sendSignInLink: (email: string, url: string, options?: { readonly setsPassword: boolean }) => Effect.Effect<void>
}

const POSTMARK_API = "https://api.postmarkapp.com/email"
/** Postmark's own discard address: the send is checked like any other, then thrown away. */
export const POSTMARK_BLACKHOLE = "test@blackhole.postmarkapp.com"
const SEND_TIMEOUT_MS = 10_000
const CHECK_TIMEOUT_MS = 5_000

export interface PostmarkSettings {
  readonly token: string
  readonly from: string
  readonly fetch?: typeof fetch
}

interface Message {
  readonly to: string
  readonly subject: string
  readonly text: string
  readonly html: string
}

/** What Postmark said. `status` 0: no answer at all (network, timeout). */
interface Answer {
  readonly status: number
  readonly code: number
  readonly message: string
}

const post = (settings: PostmarkSettings, message: Message, timeoutMs: number): Effect.Effect<Answer> =>
  Effect.promise(async () => {
    try {
      const res = await (settings.fetch ?? fetch)(POSTMARK_API, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json", "x-postmark-server-token": settings.token },
        body: JSON.stringify({
          From: settings.from,
          To: message.to,
          Subject: message.subject,
          TextBody: message.text,
          HtmlBody: message.html,
          MessageStream: "outbound",
          // Click tracking rewrites links, and these links sign people in.
          TrackLinks: "None",
          TrackOpens: false
        }),
        signal: AbortSignal.timeout(timeoutMs)
      })
      const body = (await res.json().catch(() => ({}))) as { ErrorCode?: unknown; Message?: unknown }
      return { status: res.status, code: Number(body.ErrorCode) || 0, message: String(body.Message ?? "").slice(0, 300) }
    } catch (error) {
      return { status: 0, code: 0, message: error instanceof Error ? error.name : "request failed" }
    }
  })

const delivered = (answer: Answer) => answer.status === 200 && answer.code === 0

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

const linkMessage = (to: string, url: string, setsPassword: boolean): Message => {
  const subject = setsPassword ? "Set your PocketPress password" : "Your PocketPress sign-in link"
  const lead = setsPassword
    ? "Open this link, then type the password you chose to finish."
    : "Open this link to sign in."
  const action = setsPassword ? "Finish setting your password" : "Sign in to PocketPress"
  const small = `It works once, for ${SIGN_IN_LINK_MINUTES} minutes. If you didn't ask for it, ignore this email: nothing changes.`
  return {
    to,
    subject,
    text: `${lead}\n\n${url}\n\n${small}\n`,
    html: `<!doctype html><html><body><p>${escapeHtml(lead)}</p><p><a href="${escapeHtml(url)}">${escapeHtml(action)}</a></p><p>${escapeHtml(small)}</p></body></html>`
  }
}

/**
 * The startup check: one message to Postmark's discard address. A wrong token or sender would
 * leave a server that says "check your email" and locks everyone out, so those stop it starting.
 * Anything that may pass (an outage, a rate limit, account approval) is only logged: passkeys,
 * passwords and Google/Apple still work without email.
 */
const checkSettings = Effect.fn(function* (settings: PostmarkSettings) {
  const answer = yield* post(settings, {
    to: POSTMARK_BLACKHOLE,
    subject: "PocketPress startup check",
    text: "The server started and checked its email settings.",
    html: "<p>The server started and checked its email settings.</p>"
  }, CHECK_TIMEOUT_MS)
  if (delivered(answer)) return
  const said = `HTTP ${answer.status}, ErrorCode ${answer.code}: ${answer.message}`
  // 300: a From address it won't take; 400, 401: a sender that isn't registered or confirmed.
  if (answer.status === 401 || [300, 400, 401].includes(answer.code)) {
    return yield* Effect.die(new Error(`Postmark refused the email settings (${said}). Check POSTMARK_TOKEN and MAIL_FROM.`))
  }
  yield* Effect.logError(`Couldn't confirm that email works (${said}). Starting anyway; sign-in links may not arrive.`)
})

/** How sign-in links reach people: Postmark when configured, otherwise the log. */
export class Mailer extends Context.Service<Mailer, MailerShape>()("pocketpress/Mailer") {
  static readonly layerLog = Layer.succeed(Mailer, Mailer.of({
    kind: "log",
    sendSignInLink: (email, url) => Effect.logInfo(`Sign-in link for ${email}: ${url}`)
  }))

  /** Real email. Nothing here may log a link or its token. */
  static readonly layerPostmark = (settings: PostmarkSettings) =>
    Layer.effect(
      Mailer,
      Effect.sync(() => {
        let failures: Array<number> = []
        const deliver = Effect.fn(function* (message: Message) {
          const answer = yield* post(settings, message, SEND_TIMEOUT_MS)
          if (delivered(answer)) return
          const hourAgo = Date.now() - 60 * 60_000
          failures = [...failures.filter((at) => at > hourAgo), Date.now()]
          // Postmark's own text stays out: it isn't ours to vouch for what it quotes back.
          yield* Effect.logError(`Sending a sign-in email failed (HTTP ${answer.status}, ErrorCode ${answer.code}); ${failures.length} failed in the last hour.`)
        })
        return Mailer.of({
          kind: "email",
          // Not awaited: only addresses that may sign in are mailed, so waiting would give them away by timing.
          sendSignInLink: (email, url, options) =>
            Effect.asVoid(Effect.forkDetach(deliver(linkMessage(email, url, options?.setsPassword === true))))
        })
      })
    )

  /** POSTMARK_TOKEN and MAIL_FROM: both (email) or neither (log). */
  static readonly layerFromEnvWith = (fetchImpl?: typeof fetch) =>
    Layer.unwrap(
      Effect.gen(function* () {
        const read = (name: string) =>
          Config.option(Config.String(name)).pipe(Effect.orDie, Effect.map((v) => Option.getOrElse(v, () => "").trim()))
        const token = yield* read("POSTMARK_TOKEN")
        const from = yield* read("MAIL_FROM")
        if (!token && !from) {
          yield* Effect.logWarning(
            "No email service configured: sign-in links are logged and shown in the browser that asks for them. Anyone who can reach this server can sign in as any email. Testing only; set SIGN_IN_ALLOWLIST to limit who can sign in."
          )
          return Mailer.layerLog
        }
        if (!token || !from) {
          return yield* Effect.die(new Error(`Set both POSTMARK_TOKEN and MAIL_FROM, or neither: ${token ? "MAIL_FROM" : "POSTMARK_TOKEN"} is missing.`))
        }
        const settings: PostmarkSettings = { token, from, ...(fetchImpl ? { fetch: fetchImpl } : {}) }
        yield* checkSettings(settings)
        return Mailer.layerPostmark(settings)
      })
    )

  static readonly layerFromEnv = Mailer.layerFromEnvWith()
}
