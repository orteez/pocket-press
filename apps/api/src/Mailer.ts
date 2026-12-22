import { INVITE_DAYS, SIGN_IN_LINK_MINUTES, SUBSCRIBE_CONFIRM_DAYS } from "@pocketpress/schema"
import { Config, Context, Effect, Layer, Option } from "effect"
import { SlidingWindow } from "./limits.ts"

/** Things that happened to an account that its owner should hear about, in case it wasn't them. */
export type AccountNotice = "passkey_added" | "password_changed" | "owner_viewed"

export interface SubscriptionLinks {
  readonly blogUrl: string
  readonly confirmUrl: string
  readonly unsubscribeUrl: string
}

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
  /** `url` is the app's own address: an invitation carries nothing that signs anyone in. Not sent without an email service. */
  readonly sendInvitation: (email: string, url: string) => Effect.Effect<void>
  readonly sendNotice: (email: string, notice: AccountNotice, url: string) => Effect.Effect<void>
  /** A reader typed this address into a blog's form. Not sent without an email service, where there is no form. */
  readonly sendSubscriptionConfirmation: (email: string, links: SubscriptionLinks) => Effect.Effect<void>
  /** Ask the provider to accept mail to an address it stopped after a bounce. True when it did. */
  readonly reactivate: (email: string) => Effect.Effect<boolean>
  /** What became of the last hour's messages, for admins only: it follows from who was mailed. */
  readonly lastHour: Effect.Effect<{ readonly sent: number; readonly failed: number }>
  /**
   * Whether the service itself is failing. Anyone may read this, so it comes only from test
   * messages to the provider's discard address, never from mail to a person: otherwise asking for a
   * link and watching it change would tell a stranger whether that address has an account.
   */
  readonly failing: Effect.Effect<boolean>
  /** Someone asked for a link, whoever they are: a good time to check the service, if it's been a while. */
  readonly checkService: Effect.Effect<void>
}

/** The parts of a mailer that do nothing without an email service. */
export const noMail = {
  sendInvitation: () => Effect.void,
  sendNotice: () => Effect.void,
  sendSubscriptionConfirmation: () => Effect.void,
  reactivate: () => Effect.succeed(false),
  lastHour: Effect.succeed({ sent: 0, failed: 0 }),
  failing: Effect.succeed(false),
  checkService: Effect.void
} satisfies Partial<MailerShape>

const POSTMARK_API = "https://api.postmarkapp.com/email"
const POSTMARK_REACTIVATE = "https://api.postmarkapp.com/message-streams/outbound/suppressions/delete"
/** Postmark's own discard address: the send is checked like any other, then thrown away. */
export const POSTMARK_BLACKHOLE = "test@blackhole.postmarkapp.com"
const SEND_TIMEOUT_MS = 10_000
const CHECK_TIMEOUT_MS = 5_000
/** The least time between two checks of the service. Each is a message that counts towards the monthly allowance. */
export const SERVICE_CHECK_MS = { healthy: 15 * 60_000, failing: 2 * 60_000 }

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

const request = (settings: PostmarkSettings, url: string, body: unknown, timeoutMs: number) =>
  (settings.fetch ?? fetch)(url, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json", "x-postmark-server-token": settings.token },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs)
  })

const post = (settings: PostmarkSettings, message: Message, timeoutMs: number): Effect.Effect<Answer> =>
  Effect.promise(async () => {
    try {
      const res = await request(settings, POSTMARK_API, {
        From: settings.from,
        To: message.to,
        Subject: message.subject,
        TextBody: message.text,
        HtmlBody: message.html,
        MessageStream: "outbound",
        // Click tracking rewrites links, and these links sign people in.
        TrackLinks: "None",
        TrackOpens: false
      }, timeoutMs)
      const body = (await res.json().catch(() => ({}))) as { ErrorCode?: unknown; Message?: unknown }
      return { status: res.status, code: Number(body.ErrorCode) || 0, message: String(body.Message ?? "").slice(0, 300) }
    } catch (error) {
      return { status: 0, code: 0, message: error instanceof Error ? error.name : "request failed" }
    }
  })

const delivered = (answer: Answer) => answer.status === 200 && answer.code === 0

/** 300: not an address it can mail; 406: one it stopped mailing (a bounce or a complaint). About the recipient, not the service. */
const aboutTheAddress = (answer: Answer) => answer.code === 300 || answer.code === 406

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

const linkMessage = (to: string, url: string, setsPassword: boolean): Message => {
  const subject = setsPassword ? "Set your PocketPress password" : "Your PocketPress sign-in link"
  const lead = setsPassword
    ? "Open this link, then type the password you chose to finish."
    : "Open this link to sign in."
  const action = setsPassword ? "Finish setting your password" : "Sign in to PocketPress"
  const small = `It works once, for ${SIGN_IN_LINK_MINUTES} minutes. If you didn't ask for it, ignore this email: nothing changes.`
  return compose({ to, subject, lead, url, action, small })
}

const compose = ({ to, subject, lead, url, action, small }: { to: string; subject: string; lead: string; url: string; action: string; small: string }): Message => ({
  to,
  subject,
  text: `${lead}\n\n${url}\n\n${small}\n`,
  html: `<!doctype html><html><body><p>${escapeHtml(lead)}</p><p><a href="${escapeHtml(url)}">${escapeHtml(action)}</a></p><p>${escapeHtml(small)}</p></body></html>`
})

const invitationMessage = (to: string, url: string): Message => compose({
  to,
  url,
  subject: "You're invited to PocketPress",
  lead: `You've been invited to write on PocketPress. Open it and sign in with this email address, ${to}.`,
  action: "Open PocketPress",
  small: `The invitation is for this address only and lasts ${INVITE_DAYS} days. If you weren't expecting it, ignore this email: no account is made unless you sign in.`
})

/**
 * Anyone can have this sent to anyone, so none of its words are the writer's: the blog is named by
 * its address alone, never by a title that could say anything.
 */
const confirmationMessage = (to: string, { blogUrl, confirmUrl, unsubscribeUrl }: SubscriptionLinks): Message => {
  const lead = `Someone, probably you, asked to join the email list of the blog at ${blogUrl} with this address. Open this link to confirm.`
  const small = `The link works for ${SUBSCRIBE_CONFIRM_DAYS} days. If you didn't ask, ignore this email: you won't be added.`
  const leave = "To remove this address at any time:"
  const message = compose({ to, subject: "Confirm your subscription", lead, url: confirmUrl, action: "Confirm your subscription", small })
  return {
    ...message,
    text: `${message.text}\n${leave}\n${unsubscribeUrl}\n`,
    html: message.html.replace("</body>", `<p>${escapeHtml(leave)} <a href="${escapeHtml(unsubscribeUrl)}">unsubscribe</a></p></body>`)
  }
}

const NOT_YOU = "If this wasn't you, choose \"Create an account\" on the sign-in page and set a new password for this email address. That signs out every device and removes every passkey."
const NOTICES: Record<AccountNotice, { readonly subject: string; readonly lead: string; readonly small: string }> = {
  passkey_added: { subject: "A passkey was added to your PocketPress account", lead: "A passkey was added to your account. It can be used to sign in.", small: NOT_YOU },
  password_changed: {
    subject: "Your PocketPress password changed",
    lead: "A new password was set for your account. Every other device was signed out, and any passkeys were removed.",
    small: NOT_YOU
  },
  owner_viewed: {
    subject: "The owner viewed your PocketPress account",
    lead: "The owner of this PocketPress opened your account in a read-only view. It lasts an hour at most, and nothing can be changed through it.",
    small: "They do this to fix a problem, look into a report or keep the service safe. The Privacy page says more. You don't need to do anything."
  }
}

const checkMessage: Message = {
  to: POSTMARK_BLACKHOLE,
  subject: "PocketPress email check",
  text: "The server checked that it can send email.",
  html: "<p>The server checked that it can send email.</p>"
}

/** Only bounces can be undone this way: Postmark keeps an address that reported us as spam stopped. */
const reactivate = (settings: PostmarkSettings, email: string): Effect.Effect<boolean> =>
  Effect.promise(async () => {
    try {
      const res = await request(settings, POSTMARK_REACTIVATE, { Suppressions: [{ EmailAddress: email }] }, SEND_TIMEOUT_MS)
      const body = (await res.json()) as { Suppressions?: ReadonlyArray<{ Status?: unknown }> }
      return res.status === 200 && body.Suppressions?.[0]?.Status === "Deleted"
    } catch {
      return false
    }
  })

/**
 * The startup check: one message to Postmark's discard address. A wrong token or sender would
 * leave a server that says "check your email" and locks everyone out, so those stop it starting.
 * Anything that may pass (an outage, a rate limit, account approval) is only logged: passkeys,
 * passwords and Google/Apple still work without email.
 */
const checkSettings = Effect.fn(function* (settings: PostmarkSettings) {
  const answer = yield* post(settings, checkMessage, CHECK_TIMEOUT_MS)
  if (delivered(answer)) return true
  const said = `HTTP ${answer.status}, ErrorCode ${answer.code}: ${answer.message}`
  // 300: a From address it won't take; 400, 401: a sender that isn't registered or confirmed.
  if (answer.status === 401 || [300, 400, 401].includes(answer.code)) {
    return yield* Effect.die(new Error(`Postmark refused the email settings (${said}). Check POSTMARK_TOKEN and MAIL_FROM.`))
  }
  yield* Effect.logError(`Couldn't confirm that email works (${said}). Starting anyway; sign-in links may not arrive.`)
  return false
})

/** How sign-in links reach people: Postmark when configured, otherwise the log. */
export class Mailer extends Context.Service<Mailer, MailerShape>()("pocketpress/Mailer") {
  static readonly layerLog = Layer.succeed(Mailer, Mailer.of({
    ...noMail,
    kind: "log",
    sendSignInLink: (email, url) => Effect.logInfo(`Sign-in link for ${email}: ${url}`)
  }))

  /** Real email. Nothing here may log a link, its token or a recipient. `works`: what the startup check found. */
  static readonly layerPostmark = (settings: PostmarkSettings, works = true) =>
    Layer.effect(
      Mailer,
      Effect.sync(() => {
        const hour = new SlidingWindow(60 * 60_000)
        const service = { failing: !works, checkedAt: Date.now() }
        const deliver = Effect.fn(function* (what: string, message: Message) {
          const answer = yield* post(settings, message, SEND_TIMEOUT_MS)
          if (delivered(answer)) return hour.add("sent", Date.now())
          // Postmark's own text stays out of the log: it isn't ours to vouch for what it quotes back.
          const said = `HTTP ${answer.status}, ErrorCode ${answer.code}`
          // Not counted: one bad address is no sign that email is failing.
          if (aboutTheAddress(answer)) return yield* Effect.logWarning(`Postmark won't send ${what} to its address (${said}).`)
          hour.add("failed", Date.now())
          yield* Effect.logError(`Sending ${what} failed (${said}); ${hour.peek("failed", Date.now()).count} failed in the last hour.`)
        })
        // Not awaited: only addresses that may sign in are mailed, so waiting would give them away by timing.
        const send = (what: string, message: Message) => Effect.asVoid(Effect.forkDetach(deliver(what, message)))
        const checkService = Effect.suspend(() => {
          const now = Date.now()
          if (now - service.checkedAt < (service.failing ? SERVICE_CHECK_MS.failing : SERVICE_CHECK_MS.healthy)) return Effect.void
          service.checkedAt = now
          return Effect.asVoid(Effect.forkDetach(Effect.map(post(settings, checkMessage, SEND_TIMEOUT_MS), (answer) => { service.failing = !delivered(answer) })))
        })
        return Mailer.of({
          kind: "email",
          sendSignInLink: (email, url, options) => send("a sign-in email", linkMessage(email, url, options?.setsPassword === true)),
          sendInvitation: (email, url) => send("an invitation", invitationMessage(email, url)),
          sendSubscriptionConfirmation: (email, links) => send("a subscription confirmation", confirmationMessage(email, links)),
          sendNotice: (email, notice, url) => send("an account notice", compose({ to: email, url, action: "Open PocketPress", ...NOTICES[notice] })),
          reactivate: (email) => reactivate(settings, email),
          lastHour: Effect.sync(() => ({ sent: hour.peek("sent", Date.now()).count, failed: hour.peek("failed", Date.now()).count })),
          // While it's failing, being asked is also the reason to look again: people who read the notice stop asking for links.
          failing: Effect.suspend(() => Effect.map(service.failing ? checkService : Effect.void, () => service.failing)),
          checkService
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
        return Mailer.layerPostmark(settings, yield* checkSettings(settings))
      })
    )

  static readonly layerFromEnv = Mailer.layerFromEnvWith()
}
