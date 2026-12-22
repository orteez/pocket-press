import { escapeHtml, renderNoticePage, type BlogInfo } from "@pocketpress/renderer"
import { MAX_SUBSCRIBER_EMAIL, SUBSCRIBE_CONFIRM_DAYS, SUBSCRIBER_EMAIL, type BlogSettings, type ThemeId } from "@pocketpress/schema"
import { ByteSize, Config, Effect, Option } from "effect"
import { HttpIncomingMessage, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { originOf } from "./auth.ts"
import { BlogAddress } from "./blog.ts"
import { legalShell } from "./legal.ts"
import { blockedFor, clientOf, record, SlidingWindow, trustedHops } from "./limits.ts"
import { Mailer } from "./Mailer.ts"
import { MailStore } from "./MailStore.ts"
import { Moderation } from "./Moderation.ts"
import { Publishing } from "./Publishing.ts"
import { isSameOrigin } from "./security.ts"
import { Subscribers } from "./Subscribers.ts"

/**
 * Readers joining a blog's email list (docs/adr/0006, step 1): the form's handler, and the pages
 * the confirmation email links to. The form sends mail to any address a stranger types, so it is
 * limited by client, by blog, by address and overall, and its answer never depends on the list.
 */
const FIFTEEN_MINUTES = 15 * 60_000
const DAY = 24 * 60 * 60_000
export const SUBSCRIBE_LIMITS = {
  /** Sign-ups from one client, in 15 minutes. */
  perClient: 5,
  /** For one blog, in 15 minutes. */
  perBlog: 30,
  /** For the whole server, in 15 minutes and in a day: every one may be a paid email. */
  total: 100,
  totalPerDay: 1000,
  /** Emails to one address for one blog, in 15 minutes, and for all blogs in a day. Past these nothing is sent, and the answer is the same. */
  perAddressAndBlog: 1,
  perAddressPerDay: 3,
  /** Opening or using the links in the emails, per client in 15 minutes. */
  linksPerClient: 100
}

const limiters = new WeakMap<object, { short: SlidingWindow; day: SlidingWindow }>()
/** Counts live as long as the list they guard. */
const windowsFor = (list: object) => {
  let w = limiters.get(list)
  if (!w) limiters.set(list, (w = { short: new SlidingWindow(FIFTEEN_MINUTES), day: new SlidingWindow(DAY) }))
  return w
}

const MAX_FORM_BYTES = 4096
const text = (status: number, message: string) =>
  HttpServerResponse.text(message, { status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } })

const formBody = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest
  return yield* request.text.pipe(
    Effect.map((t) => Option.some(new URLSearchParams(t))),
    Effect.timeoutOrElse({ duration: "20 seconds", orElse: () => Effect.succeed(Option.none<URLSearchParams>()) }),
    Effect.catchCause(() => Effect.succeed(Option.none<URLSearchParams>())),
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(MAX_FORM_BYTES))
  )
})

/** The answer to a blog's sign-up form, on the blog's own host and in its own theme. */
const blogNotice = (o: { themeId: ThemeId; blog: BlogInfo; heading: string; text: string; status?: number; csp: string; headers?: Record<string, string> }) =>
  HttpServerResponse.text(renderNoticePage(o), {
    status: o.status ?? 200,
    contentType: "text/html; charset=utf-8",
    headers: { "cache-control": "no-store", "content-security-policy": o.csp, "x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin", ...o.headers }
  })

/** `POST /subscribe` on a blog (or `/@handle/subscribe` without blog subdomains). */
export const signUp = Effect.fnUntraced(function* (handle: string, cspFor: (look: { themeId: ThemeId; tweaks: BlogSettings["tweaks"] }) => string) {
  const request = yield* HttpServerRequest.HttpServerRequest
  const mailer = yield* Mailer
  // Without email nothing can be confirmed, so there is no list to join.
  if (mailer.kind !== "email") return text(404, "Not found")
  const address = yield* BlogAddress
  const publicUrl = yield* Config.option(Config.String("PUBLIC_URL"))
  // Another site's page must not sign its visitors' addresses (and their rate limits) up here.
  const origin = request.headers["origin"]
  if (origin !== undefined && !isSameOrigin(origin, [request.headers["host"], URL.parse(request.originalUrl)?.host, request.headers["x-forwarded-host"], address.ownHost(handle)])) {
    return text(403, "Cross-site request refused.")
  }
  const publishing = yield* Publishing
  const found = yield* publishing.blogByHandle(handle)
  if (Option.isNone(found)) return text(404, "No blog here.")
  const { userId, blog }: { userId: string; blog: BlogSettings } = found.value
  const moderation = yield* Moderation
  if (yield* moderation.isTakenDown(userId)) return text(410, "This blog is no longer available.")

  const url = address.urlFor(handle, request)
  const answer = (heading: string, message: string, status = 200, headers: Record<string, string> = {}) =>
    blogNotice({ themeId: blog.themeId, blog: { title: blog.title, description: blog.description, url, tweaks: blog.tweaks }, heading, text: message, status, csp: cspFor({ themeId: blog.themeId, tweaks: blog.tweaks }), headers })
  const sent = () => answer("Check your email",
    `If that address isn't on the list yet, we've sent it a link to confirm. The link works for ${SUBSCRIBE_CONFIRM_DAYS} days.`)

  const body = yield* formBody
  if (Option.isNone(body)) return answer("That didn't work", "Go back and try again.", 400)
  // A bot fills in the field a person can't see: say the same and keep nothing.
  if ((body.value.get("website") ?? "") !== "") return sent()
  const email = (body.value.get("email") ?? "").trim().toLowerCase()
  if (email.length > MAX_SUBSCRIBER_EMAIL || !SUBSCRIBER_EMAIL.test(email)) {
    return answer("Check the address", "That doesn't look like an email address. Go back and try again.", 400)
  }

  const subscribers = yield* Subscribers
  const windows = windowsFor(subscribers)
  const now = Date.now()
  const client = clientOf(request, yield* trustedHops)
  const rules = [
    { limiter: windows.short, key: `c|${client}`, max: SUBSCRIBE_LIMITS.perClient },
    { limiter: windows.short, key: `b|${userId}`, max: SUBSCRIBE_LIMITS.perBlog },
    { limiter: windows.short, key: "all", max: SUBSCRIBE_LIMITS.total },
    { limiter: windows.day, key: "all", max: SUBSCRIBE_LIMITS.totalPerDay }
  ]
  const wait = blockedFor(rules, now)
  if (wait !== undefined) return answer("Too many sign-ups", "Please try again later.", 429, { "retry-after": String(Math.max(1, wait)) })
  record(rules, now)

  // Past an address's own limit the answer doesn't change: saying so would tell that someone had typed it.
  const forAddress = [
    { limiter: windows.short, key: `a|${userId}|${email}`, max: SUBSCRIBE_LIMITS.perAddressAndBlog },
    { limiter: windows.day, key: `a|${email}`, max: SUBSCRIBE_LIMITS.perAddressPerDay }
  ]
  if (blockedFor(forAddress, now) !== undefined) return sent()
  record(forAddress, now)

  const mailStore = yield* MailStore
  /** The app's own address: email can't be on without PUBLIC_URL, so a request's Host never ends up in a link. */
  const home = originOf(request, publicUrl)
  // Not awaited: how long this takes must not say whether the address was already there.
  yield* Effect.forkDetach(Effect.gen(function* () {
    // An address that bounced or reported us isn't mailed again, so there's nothing to keep.
    if (Option.isSome(yield* mailStore.blockOf(email))) return
    const tokens = yield* subscribers.request(userId, email)
    if (Option.isNone(tokens)) return
    yield* mailer.sendSubscriptionConfirmation(email, {
      blogUrl: url,
      confirmUrl: `${home}/subscribe/confirm?token=${tokens.value.confirm}`,
      unsubscribeUrl: `${home}/unsubscribe?token=${tokens.value.unsubscribe}`
    })
  }).pipe(Effect.catchCause(() => Effect.logError("A blog sign-up couldn't be saved or mailed."))))
  return sent()
})

/** A page on the app's own host. Its address holds a token, so it is never cached, indexed or passed on as a referrer. */
const page = (title: string, body: string, status = 200) =>
  legalShell(`${title} · PocketPress`, `<h1>${escapeHtml(title)}</h1>${body}`, status, {
    "cache-control": "no-store", "referrer-policy": "no-referrer", "x-robots-tag": "noindex"
  })

const button = (action: string, label: string, fields = "") => `<form method="post" action="${escapeHtml(action)}">${fields}<button type="submit">${escapeHtml(label)}</button></form>`

const expired = () => page("This link doesn't work", `<p>It may have expired, or a newer one was sent. You can sign up again on the blog.</p>`, 404)
const gone = () => page("You're not on the list", `<p>That address isn't on this list, so there's nothing to remove.</p>`)

/** The pages the emailed links open. Each only changes something when its button is pressed: mail scanners open links. */
export const SubscribeRoutes = HttpRouter.use(Effect.fnUntraced(function* (router) {
  const subscribers = yield* Subscribers
  const publishing = yield* Publishing
  const moderation = yield* Moderation
  const address = yield* BlogAddress
  const hops = yield* trustedHops
  const windows = windowsFor(subscribers)

  const withToken = <E, R>(run: (token: string) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const rules = [{ limiter: windows.short, key: `l|${clientOf(request, hops)}`, max: SUBSCRIBE_LIMITS.linksPerClient }]
      const now = Date.now()
      if (blockedFor(rules, now) !== undefined) return page("Too many tries", `<p>Please try again in a few minutes.</p>`, 429)
      record(rules, now)
      // Only what a token can look like reaches the store (Postgres refuses a NUL byte, for one).
      const token = URL.parse(request.url, "http://x")?.searchParams.get("token") ?? ""
      return yield* run(/^[A-Za-z0-9_-]{1,100}$/.test(token) ? token : "")
    })

  /** The blog a list belongs to, as words for the page. */
  const blogOf = Effect.fnUntraced(function* (userId: string) {
    const blog = yield* publishing.getBlog(userId)
    const request = yield* HttpServerRequest.HttpServerRequest
    return Option.match(blog, {
      onNone: () => "this blog",
      onSome: (b) => `<a href="${escapeHtml(address.urlFor(b.handle, request))}">${escapeHtml(b.title)}</a>`
    })
  })
  const unavailable = () => page("This blog is no longer available", `<p>There's nothing to sign up to.</p>`, 410)

  yield* router.add("GET", "/subscribe/confirm", withToken((token) => Effect.gen(function* () {
    const found = yield* subscribers.findByConfirm(token)
    if (Option.isNone(found)) return expired()
    if (yield* moderation.isTakenDown(found.value.userId)) return unavailable()
    return page("Confirm your subscription",
      `<p>Add ${escapeHtml(found.value.email)} to the email list of ${yield* blogOf(found.value.userId)}?</p>${button(`/subscribe/confirm?token=${token}`, "Confirm")}`)
  })))
  yield* router.add("POST", "/subscribe/confirm", withToken((token) => Effect.gen(function* () {
    const found = yield* subscribers.findByConfirm(token)
    if (Option.isNone(found)) return expired()
    if (yield* moderation.isTakenDown(found.value.userId)) return unavailable()
    if (Option.isNone(yield* subscribers.confirm(token))) return expired()
    return page("You're on the list",
      `<p>${escapeHtml(found.value.email)} is on the email list of ${yield* blogOf(found.value.userId)}. The email we sent you has a link to leave it.</p>`)
  })))
  yield* router.add("GET", "/unsubscribe", withToken((token) => Effect.gen(function* () {
    const found = yield* subscribers.findByUnsubscribe(token)
    if (Option.isNone(found)) return gone()
    return page("Unsubscribe",
      `<p>Take ${escapeHtml(found.value.email)} off the email list of ${yield* blogOf(found.value.userId)}?</p>${button(`/unsubscribe?token=${token}`, "Unsubscribe")}`)
  })))
  // Also what a mail app's own "unsubscribe" button posts to (RFC 8058), once newsletters are sent: no Origin, no cookie.
  yield* router.add("POST", "/unsubscribe", withToken((token) => Effect.gen(function* () {
    const body = yield* formBody
    if (Option.isSome(body) && body.value.get("erase") === "1") {
      yield* subscribers.erase(token)
      return page("Address deleted", `<p>Your address is gone from this list.</p>`)
    }
    const found = yield* subscribers.unsubscribe(token)
    if (Option.isNone(found)) return gone()
    // Never confirmed: it's been deleted outright.
    if (found.value.status === "pending") return page("Address deleted", `<p>${escapeHtml(found.value.email)} is gone from this list.</p>`)
    return page("You've unsubscribed",
      `<p>${escapeHtml(found.value.email)} won't be emailed by ${yield* blogOf(found.value.userId)}. The writer's list still shows that it unsubscribed.</p>
<p>To remove the address from the list altogether:</p>${button(`/unsubscribe?token=${token}`, "Delete my address", `<input type="hidden" name="erase" value="1">`)}`)
  })))
}))
