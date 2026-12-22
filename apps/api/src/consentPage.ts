import { escapeHtml as esc } from "@pocketpress/renderer"
import { HttpServerResponse } from "effect/http"
import { createHash } from "node:crypto"
import type { AssistantScope } from "./Connections.ts"

/**
 * The page where a writer decides whether an app may connect. Server-rendered, with no script, never
 * framed, never cached. Everything that comes from the app is escaped and labelled as its own claim.
 */
const CSS = `
:root{color-scheme:light dark;--bg:#fbfaf8;--fg:#1c1917;--muted:#57534e;--line:#d6d3d1;--accent:#9a3412;--on:#fff}
@media(prefers-color-scheme:dark){:root{--bg:#171513;--fg:#f5f5f4;--muted:#a8a29e;--line:#44403c;--accent:#fdba74;--on:#1c1917}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,sans-serif}
main{max-width:30rem;margin:0 auto;padding:32px 20px 64px;overflow-wrap:anywhere}
h1{font-size:1.5rem;line-height:1.25;margin:0 0 .6em}h2{font-size:1rem;margin:1.4em 0 .2em}
ul{margin:0;padding-left:1.2em}.muted{color:var(--muted);font-size:.9rem}
.app{border:1px solid var(--line);border-radius:12px;padding:12px 14px;margin:16px 0}.app p{margin:.3em 0}.host{font-weight:700;font-size:1.1rem}
.warn{border-left:4px solid var(--accent);padding-left:12px}
button,.button{display:block;width:100%;min-height:48px;margin-top:12px;padding:11px;border-radius:12px;border:1px solid var(--line);background:none;color:var(--fg);font:600 1rem system-ui,sans-serif;text-align:center;text-decoration:none;cursor:pointer}
button.main{background:var(--accent);border-color:var(--accent);color:var(--on)}
`
const CSS_HASH = createHash("sha256").update(CSS).digest("base64")

/**
 * `formTarget`: where the answer to the form sends the browser. Browsers apply form-action to that
 * redirect too, so the app's own origin has to be allowed on the page that asks.
 */
const page = (title: string, body: string, status: number, formTarget = "") =>
  HttpServerResponse.text(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)} · PocketPress</title><style>${CSS}</style></head><body><main>${body}</main></body></html>`,
    {
      status, contentType: "text/html; charset=utf-8",
      headers: {
        // no-transform: never compressed, since it mixes a secret (the form's proof) with text the app wrote.
        "cache-control": "no-store, no-transform",
        "content-security-policy": `default-src 'none'; style-src 'sha256-${CSS_HASH}'; form-action 'self'${formTarget}; frame-ancestors 'none'; base-uri 'none'`,
        "x-frame-options": "DENY",
        // Not no-referrer: that would blank the Origin header the server checks on the answer.
        "referrer-policy": "same-origin"
      }
    }
  )

export interface Problem {
  readonly title: string
  readonly message: string
  readonly status: number
  /** Tell the app. A link to press, never an automatic redirect: a stranger chose the address. */
  readonly back?: { readonly url: string; readonly host: string }
}
export const problemPage = ({ title, message, status, back }: Problem) =>
  page(title, `<h1>${esc(title)}</h1><p>${esc(message)}</p>${back ? `<a class="button" rel="noreferrer" href="${esc(back.url)}">Go back to ${esc(back.host)}</a>` : ""}<a class="button" href="/">Open PocketPress</a>`, status)

export interface ConsentView {
  readonly email: string
  readonly name: string
  readonly clientHost: string
  readonly redirectUri: string
  readonly loopback: boolean
  readonly scopes: ReadonlyArray<AssistantScope>
  readonly request: string
  readonly proof: string
}

export const consentPage = (v: ConsentView) => {
  const redirect = new URL(v.redirectUri)
  const suggest = v.scopes.includes("suggest")
  // A policy can't name an IPv6 address, so that one case allows http addresses in general.
  const formTarget = redirect.hostname.startsWith("[") ? " http:" : ` ${redirect.origin}`
  return page("Connect an app", `<h1>Let this app connect to your PocketPress?</h1>
<div class="app"><p class="host">${esc(v.clientHost)}</p>
<p>It calls itself “<bdi>${esc(v.name)}</bdi>”.</p>
<p class="muted">Any app can use any name. Check that the address above is the one you expect.</p></div>
${v.loopback
    ? `<p class="warn">Afterwards you go back to <strong>${esc(redirect.host)}</strong>, a program on this device. Continue only if you just started connecting an app here yourself.</p>`
    : `<p>Afterwards you go back to <strong>${esc(redirect.host)}</strong>.</p>`}
<h2>It could</h2><ul><li>Read your posts, drafts and inbox notes</li>${suggest ? "<li>Start new drafts, marked as written by AI</li><li>Add versions and other wordings next to your text</li>" : ""}</ul>
<h2>It could never</h2><ul><li>Change or delete anything you wrote</li><li>Publish, or choose a version for you</li></ul>
<p class="muted">What it reads goes to the people who run that app. It stays connected until you disconnect it in Assistants, or until 30 days pass without use. You're signed in as ${esc(v.email)}.</p>
<form method="post" action="/oauth/authorize"><input type="hidden" name="request" value="${esc(v.request)}"><input type="hidden" name="proof" value="${esc(v.proof)}">
<button class="main" name="decision" value="allow">Allow</button>
${suggest ? `<button name="decision" value="read">Allow reading only</button>` : ""}
<button name="decision" value="deny">Cancel</button></form>`, 200, formTarget)
}
