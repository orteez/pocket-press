import { MAX_REPORT_DETAILS, REPORT_REASONS, VIEW_DAYS_KEPT, type ReportReason } from "@pocketpress/schema"
import { Config, Effect, Layer, Option } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { blockedFor, makeClientIp, record, SlidingWindow } from "./limits.ts"
import { Moderation } from "./Moderation.ts"
import { Publishing } from "./Publishing.ts"

/**
 * The pages a service owes its readers: Terms, Privacy, and the form for reporting a blog.
 * Server-rendered and script-free, so they work for anyone with a link (a reader who has never
 * signed in, a search engine, a regulator) and never depend on the app having loaded.
 *
 * THE TERMS AND PRIVACY TEXT IS A DRAFT, written from what the code actually does. It has not
 * been reviewed by a lawyer, says so on the page, and must be before real people rely on it.
 */
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

/** When the draft text last changed. Update it with the text. */
export const LEGAL_UPDATED = "2026-12-22"

const CSS = `
:root{color-scheme:light dark;--bg:#fbfaf8;--fg:#1c1917;--muted:#57534e;--line:#e7e5e4;--accent:#9a3412}
@media(prefers-color-scheme:dark){:root{--bg:#171513;--fg:#f5f5f4;--muted:#a8a29e;--line:#2e2a27;--accent:#fdba74}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:17px/1.6 Georgia,serif}
main{max-width:40rem;margin:0 auto;padding:24px 20px 64px}
h1{font:700 1.7rem/1.2 system-ui,sans-serif;margin:.4em 0}h2{font:650 1.15rem/1.3 system-ui,sans-serif;margin:1.8em 0 .3em}
a{color:var(--accent)}nav{font:.9rem system-ui,sans-serif;display:flex;gap:16px;flex-wrap:wrap;color:var(--muted)}
.draft{border:1px solid var(--accent);border-radius:10px;padding:10px 14px;font:.9rem/1.45 system-ui,sans-serif;margin:16px 0}
.muted{color:var(--muted);font:.9rem system-ui,sans-serif}
label{display:block;font:600 .9rem system-ui,sans-serif;margin:16px 0 4px}
input,select,textarea{width:100%;font:inherit;font-size:1rem;padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:transparent;color:inherit}
textarea{min-height:9rem}button{font:600 1rem system-ui,sans-serif;padding:12px 20px;margin-top:20px;border:0;border-radius:10px;background:var(--accent);color:var(--bg);min-height:44px}
.hp{position:absolute;left:-9999px;height:0;overflow:hidden}`

export const legalShell = (title: string, body: string, status = 200, headers: Record<string, string> = {}) =>
  HttpServerResponse.text(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title><style>${CSS}</style></head><body><main>
<nav><a href="/">PocketPress</a><a href="/terms">Terms</a><a href="/privacy">Privacy</a></nav>${body}</main></body></html>`,
    { status, contentType: "text/html; charset=utf-8", headers: { "cache-control": "no-cache", ...headers } }
  )

interface Who { readonly company: string; readonly contact: string }

const draftNotice = `<p class="draft"><strong>Draft.</strong> This text describes what PocketPress does today. It has not been reviewed by a lawyer yet and is not final. Anything in [square brackets] is still to be filled in.</p>`

const terms = ({ company, contact }: Who) => `<h1>Terms of Service</h1><p class="muted">Last updated ${LEGAL_UPDATED}</p>${draftNotice}
<p>These terms are between you and ${esc(company)} ("we", "us"), who run PocketPress. By creating an account or using the service you agree to them.</p>
<h2>Your account</h2><p>You must be at least 16 and able to form a binding contract. Keep your sign-in methods to yourself; what happens under your account is on you. Tell us at ${esc(contact)} if you think someone else has got in.</p>
<h2>Your readers' addresses</h2><p>Readers can ask to join your blog's email list, and are added only after they confirm. The list is yours to download. Use it only for what they signed up for, follow the laws on sending email that apply to you, and stop writing to anyone who unsubscribes or asks you to.</p>
<h2>Your writing is yours</h2><p>You keep all rights to what you write. You give us permission to store it, process it, and show it to the people you choose: on your own devices, and, for posts you publish, to anyone on your public blog. That permission ends when you delete the content or your account, except for copies in short-lived backups.</p>
<h2>What you can't publish</h2><p>Nothing illegal; nothing that infringes someone else's copyright or other rights; nothing that sexualizes children (we report that to the authorities); no harassment, threats, or doxxing; no spam, scams, phishing or malware. We may remove content or take a blog down, with or without notice, if we think these rules are broken or the law requires it. A reader can report a blog from the "Report" link at the bottom of any blog page.</p>
<h2>Copyright complaints</h2><p>If you believe a blog here infringes your copyright, use the report form and choose "copyright", or write to our designated agent: ${esc(contact)} [designated agent registration pending]. Please include what work was copied, where it appears, your contact details, a statement that you believe in good faith the use is not authorized, and a statement, under penalty of perjury, that the notice is accurate and that you're the owner or authorized to act for them. We remove infringing material when properly notified, and we end the accounts of writers who repeatedly infringe.</p>
<h2>AI features</h2><p>PocketPress can connect assistants (such as Claude) to your drafts through access tokens you create. They are off unless you set them up. It may also offer Editor's read, where an AI reads a post when you ask and writes notes about it; wording suggestions, where it proposes other ways to say a passage; and fixing mistakes, where it proposes corrections to spelling, grammar and punctuation. You choose which to keep. All three ask your permission first and never change your text themselves. You can switch them off in Settings. Text an AI or assistant writes is marked as theirs in the version history. You decide what is published. AI output, notes, suggestions and fixes included, may be wrong or resemble existing work; check it before you rely on it or publish it.</p>
<h2>Our service</h2><p>The service is provided "as is". It is early software: keep your own copy of anything you can't afford to lose (Account, then "Download my data"). We may change or stop features, and we'll try to give notice before ending the service. To the extent the law allows, we are not liable for indirect or consequential losses, and our total liability is limited to what you paid us in the last 12 months [or $100 if nothing]. Nothing in these terms limits liability that can't be limited by law.</p>
<h2>Ending things</h2><p>You can delete your account at any time (Account, then "Delete my account"); that erases your content. We can suspend or end accounts that break these terms.</p>
<h2>Law and courts</h2><p>California law governs these terms, and disputes go to the state and federal courts in [county], California, unless the law gives you the right to go elsewhere.</p>
<h2>Changes and contact</h2><p>If we change these terms in a way that matters, we'll tell you in the app or by email before it applies. Questions: ${esc(contact)}.</p>`

const privacy = ({ company, contact }: Who) => `<h1>Privacy Policy</h1><p class="muted">Last updated ${LEGAL_UPDATED}</p>${draftNotice}
<p>${esc(company)} runs PocketPress. This explains what we collect, why, who else handles it, and what you can do about it.</p>
<h2>What we collect</h2>
<p><strong>Your email address</strong>, to sign you in and to reach you about your account. <strong>Your password</strong>, if you set one, only as a salted scrypt hash: we can't read it. <strong>Your passkeys</strong>, if you add any: the name you give each one, its public key and when it was last used. Your fingerprint, face and the passkey's secret stay on your device. If you sign in with Google or Apple we receive your verified email address from them, and nothing else.</p>
<p><strong>Your writing</strong>: posts (every block and its versions, including text written by an assistant), inbox notes, tags, and your blog's name, address, theme and series. <strong>Your settings</strong> (for example whether AI is on) and the <strong>names of assistant tokens</strong> you create (the tokens themselves are stored only as hashes). If you let an app connect: the name and web address it gave, what you allowed, and when it connected and was last used.</p>
<p><strong>AI use</strong>, if you use Editor's read, wording suggestions or fixing mistakes: when you allowed it, and for each request when it was, what it cost us and whether it worked. We don't store the text we sent or the answers on our servers. Notes stay on your device; a suggestion or fix you keep becomes part of your post.</p>
<p><strong>Email we send you</strong>: Postmark, which delivers it, keeps each message and its delivery details for 45 days. If mail to your address bounces or you report it as spam, Postmark and we both note that, so it isn't sent again. We don't track whether you open our emails or click in them.</p>
<p><strong>Technical data</strong>: a session cookie that keeps you signed in, and our server's normal request logs (time, address requested, your IP address, device type), which we keep to run and secure the service.</p>
<p><strong>Reader counts</strong>: when someone opens a published post, our server adds one to a total for that post and day, under the name of the site the reader came from if the browser says one (such as news.example, never the page on it). The writer sees those totals. We count this from the request for the page itself: there's no script, pixel or cookie, and the totals hold no IP address, device or anything else about the reader. The browser's description of itself is looked at to leave out obvious bots, and isn't stored with the count.</p>
<p>We don't use advertising or analytics trackers, we don't load third-party scripts, fonts or images, and we set no cookies other than the session cookie. We do not sell or share your personal information for advertising. We don't respond to "Do Not Track" signals differently, because we don't track you across sites.</p>
<h2>If you join a blog's email list</h2><p>You don't need an account. When you type your address into the form on a blog, we email you a link, and you're on the list only after you confirm with it. We keep your address, when you signed up, confirmed and unsubscribed, and which blog it was for. The blog's writer can see and download the addresses that confirmed; we collect them on the writer's behalf, and what the writer does with a downloaded copy is up to them. An address that isn't confirmed is deleted after 7 days and never shown to the writer. The confirmation email has a link that takes you off the list at any time, and lets you have the address deleted altogether. You can also write to ${esc(contact)}. A writer's list is deleted with their account.</p>
<h2>Who handles it for us</h2><p>Hosting and database: Railway (servers) and Neon (database), in the United States. Email: Postmark (AC PM LLC, part of ActiveCampaign), whose servers are near Chicago in the United States and on Amazon Web Services. It delivers sign-in links, invitations, notices about your account and confirmations for blog email lists, and nothing else. AI: Anthropic, the company that makes Claude, in the United States, only if you use Editor's read, wording suggestions or fixing mistakes (below). If you connect an assistant, whatever that assistant reads is processed under that provider's terms; you choose whether to connect one. We share information if the law requires it, or to protect people from harm.</p>
<h2>AI help and Anthropic</h2><p>Where this service offers these, nothing goes to Anthropic until you have allowed it. Then, each time you ask for a read or for suggestions, we send that post's title, the text you see in it and anything you type in the request (not its other versions, not your other posts, not your email address) to Anthropic's API. When you ask it to fix mistakes, we send only the text you see in that one block. Anthropic deletes what it receives and what it answers within 30 days. The exceptions are material its safety systems flag as breaking its usage policy, which it may keep for up to 2 years, and material the law makes it keep. Under its commercial terms Anthropic does not use this to train its models. To stop, switch AI off in Settings; we then ask again before anything is sent.</p>
<h2>When we look at your account</h2><p>The owner of the service can open your account in a read-only view, for at most an hour, to fix a problem you asked about, to look into a report, or to keep the service safe. They can't change anything while they do, and every start and end is logged with who looked and at whose account. If this service sends email, we also email you when it happens, unless mail to you has bounced or been reported as spam. We don't look otherwise.</p>
<h2>What's public</h2><p>Only what you publish. A published post, your blog's name and description, and its address are visible to anyone, and search engines may keep copies. Drafts and the inbox are private to your account.</p>
<h2>How long we keep it</h2><p>While your account exists. Reader counts are kept for ${VIEW_DAYS_KEPT} days, and go sooner if you delete the post. When you delete your account we erase your account, writing, blog, reader counts and settings from our database straight away; copies in database backups expire within [30 days]. We keep reports about blogs (and what we did about them) as a record, and server logs for [30 days].</p>
<h2>Your choices</h2><p><strong>See and download your data:</strong> Account, then "Download my data" gives you a file with everything we hold. <strong>Delete it:</strong> Account, then "Delete my account". <strong>Correct it:</strong> edit it in the app. <strong>Ask us anything</strong> about your data, or tell us you want something changed: ${esc(contact)}. California residents have the right to know, delete, correct, and opt out of sale or sharing of personal information; we don't sell or share it, and we don't treat you differently for asking. People in the EU or UK have similar rights and may complain to their data protection authority.</p>
<h2>Children</h2><p>PocketPress is not for children under 16 and we don't knowingly collect their information. If you think a child has an account, tell us and we'll delete it.</p>
<h2>Security</h2><p>Traffic is encrypted, passwords and tokens are hashed, and sessions can be ended. No system is perfectly secure. If something we hold about you is exposed we will tell you, and the authorities where the law requires, within the time it requires.</p>
<h2>Changes</h2><p>We'll update this page and its date when things change, and tell you in the app if the change matters.</p>`

const REASON_LABEL: Record<ReportReason, string> = {
  copyright: "It copies my work (copyright)", illegal: "It is illegal or harms children", abuse: "Harassment, threats or hate",
  spam: "Spam, scam, phishing or malware", other: "Something else"
}

const form = (blog: string, page: string, error?: string) => `<h1>Report a blog</h1>
<p class="muted">Tell us what's wrong and we'll look at it. You don't need an account. For copyright, please say what was copied and where your original is, and give a way to reach you.</p>
${error ? `<p class="draft" role="alert">${esc(error)}</p>` : ""}
<form method="post" action="/report">
<label for="blog">Blog address (the name after @, or before the first dot)</label><input id="blog" name="blog" required maxlength="60" value="${esc(blog)}" autocapitalize="none" autocomplete="off">
<label for="page">Page (optional)</label><input id="page" name="page" maxlength="200" value="${esc(page)}" autocapitalize="none" autocomplete="off">
<label for="reason">What's the problem?</label><select id="reason" name="reason">${REPORT_REASONS.map((r) => `<option value="${r}">${esc(REASON_LABEL[r])}</option>`).join("")}</select>
<label for="details">Details</label><textarea id="details" name="details" maxlength="${MAX_REPORT_DETAILS}" required></textarea>
<label for="contact">How can we reach you? (optional, but we can't ask questions without it)</label><input id="contact" name="contact" maxlength="200" autocomplete="email">
<div class="hp" aria-hidden="true"><label>Leave this empty<input name="website" tabindex="-1" autocomplete="off"></label></div>
<button type="submit">Send report</button></form>`

/**
 * Report submissions in a rolling window: per client (the address the proxy saw, never a header the
 * sender can choose), per blog (so one blog can't bury the queue), and a high ceiling overall. The
 * ceiling is only reached by an attack from many addresses; a single address can't use it up.
 */
export const REPORT_LIMITS = { windowMs: 15 * 60_000, perClient: 5, perBlog: 30, total: 600 }
const sent = new SlidingWindow(REPORT_LIMITS.windowMs, 20_000)
const rulesFor = (client: string, handle: string) => [
  { limiter: sent, key: `c|${client}`, max: REPORT_LIMITS.perClient },
  { limiter: sent, key: `b|${handle}`, max: REPORT_LIMITS.perBlog },
  { limiter: sent, key: "all", max: REPORT_LIMITS.total }
]

export const LegalRoutes = Layer.mergeAll(
  HttpRouter.use(Effect.fnUntraced(function* (router) {
    const company = (yield* Config.String("LEGAL_NAME").pipe(Config.withDefault("[company name]")))
    const contact = (yield* Config.String("CONTACT_EMAIL").pipe(Config.withDefault("[contact email]")))
    const who: Who = { company, contact }
    const moderation = yield* Moderation
    const publishing = yield* Publishing
    const clientIp = yield* makeClientIp
    yield* router.add("GET", "/terms", Effect.sync(() => legalShell("Terms of Service · PocketPress", terms(who))))
    yield* router.add("GET", "/privacy", Effect.sync(() => legalShell("Privacy Policy · PocketPress", privacy(who))))
    yield* router.add("GET", "/report", Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const q = URL.parse(request.url, "http://x")?.searchParams
      return legalShell("Report a blog · PocketPress", form(q?.get("blog") ?? "", q?.get("page") ?? ""))
    }))
    yield* router.add("POST", "/report", Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const body = new URLSearchParams((yield* request.text).slice(0, 20_000))
      const field = (k: string, max: number) => (body.get(k) ?? "").trim().slice(0, max)
      const handle = field("blog", 60).replace(/^@/, "").toLowerCase()
      const reason = REPORT_REASONS.find((r) => r === body.get("reason")) ?? "other"
      const details = field("details", MAX_REPORT_DETAILS)
      const page = field("page", 200).replace(/^\/+/, "")
      const contact = field("contact", 200)
      // A bot fills in the field a person can't see: say thanks and keep nothing.
      if (field("website", 10) !== "") return legalShell("Thank you · PocketPress", `<h1>Thank you</h1><p>We've received your report.</p>`)
      if (handle === "" || details === "") return legalShell("Report a blog · PocketPress", form(handle, page, "Say which blog and what the problem is."), 400)
      const rules = rulesFor(yield* clientIp, handle)
      if (blockedFor(rules, Date.now()) !== undefined) {
        return legalShell("Report a blog · PocketPress", `<h1>Too many reports</h1><p>Please try again in a few minutes.</p>`, 429)
      }
      // Only blogs that exist can be reported: made-up names would fill the queue with reports nobody can act on.
      if (Option.isNone(yield* publishing.blogByHandle(handle.split(".")[0]!))) {
        return legalShell("Report a blog · PocketPress", form(handle, page, "We couldn't find a blog at that address. Check the name after the @."), 404)
      }
      record(rules, Date.now())
      yield* moderation.report({ handle, reason, details, ...(page ? { postSlug: page } : {}), ...(contact ? { contact } : {}) })
      return legalShell("Thank you · PocketPress", `<h1>Thank you</h1><p>We've received your report and will look at it. If you gave a way to reach you, we may write to you.</p>`)
    }))
  }))
)
