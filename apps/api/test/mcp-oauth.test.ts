import { ConfigProvider, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { createHash } from "node:crypto"
import { afterEach, describe, expect, it, vi } from "vitest"
import { BlogAddress } from "../src/blog.ts"
import { ClientRefused } from "../src/clientMetadata.ts"
import { ALL_SCOPES, MAX_CONNECTIONS } from "../src/Connections.ts"
import { ApiRoutes } from "../src/handlers.ts"
import { Mailer } from "../src/Mailer.ts"
import { McpRoutes } from "../src/mcp.ts"
import { mcpOAuthRoutesWith, OAUTH_LIMITS } from "../src/mcpOAuth.ts"
import { stores, usingPostgres } from "./layers.ts"

const apps: Array<{ dispose: () => Promise<void> }> = []
afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(apps.splice(0).map((a) => a.dispose()))
})

const HOME = "https://pp.test"
const APP = "https://assistant.test/client.json"
const BACK = "https://assistant.test/back"
const OWNER = "owner@example.com"
const verifier = "correct-horse-battery-staple-correct-horse-battery"
const challenge = createHash("sha256").update(verifier).digest("base64url")
const document = (over: Record<string, unknown> = {}) =>
  ({ client_id: APP, client_name: "Helper", redirect_uris: [BACK, "http://127.0.0.1/cb"], grant_types: ["authorization_code", "refresh_token"], ...over })

const makeApp = (options: { env?: Record<string, string>; site?: (clientId: string) => unknown } = {}) => {
  const fetched: Array<string> = []
  const config = ConfigProvider.layer(ConfigProvider.fromEnv({ env: { PUBLIC_URL: HOME, SUPER_ADMIN_EMAILS: OWNER, TRUSTED_PROXY_HOPS: "1", WRITES_PER_MINUTE: "100000", READS_PER_MINUTE: "100000", ...options.env } }))
  const oauth = mcpOAuthRoutesWith(async (id) => {
    fetched.push(id)
    const answer = options.site ? options.site(id) : document({ client_id: id })
    if (answer instanceof Error) throw answer
    return { text: typeof answer === "string" ? answer : JSON.stringify(answer), cacheControl: "" }
  })
  const app = HttpRouter.toWebHandler(
    Layer.mergeAll(ApiRoutes, McpRoutes, oauth).pipe(Layer.provide([stores.pipe(Layer.provide(config)), BlogAddress.layer.pipe(Layer.provide(config)), Mailer.layerLog, HttpServer.layerServices, config])),
    { disableLogger: true }
  ) as unknown as { handler: (r: Request) => Promise<Response>; dispose: () => Promise<void> }
  apps.push(app)
  interface Opts { body?: unknown; form?: Record<string, string> | string; cookie?: string | undefined; headers?: Record<string, string>; ip?: string }
  const call = (method: string, path: string, { body, form, cookie, headers, ip = "1.1.1.1" }: Opts = {}) =>
    app.handler(new Request(`${HOME}${path}`, {
      method, redirect: "manual",
      headers: {
        "x-forwarded-for": ip, ...(body === undefined ? {} : { "content-type": "application/json" }), ...(form === undefined ? {} : { "content-type": "application/x-www-form-urlencoded" }),
        ...(cookie ? { cookie } : {}), ...headers
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : form !== undefined ? { body: typeof form === "string" ? form : new URLSearchParams(form).toString() } : {})
    }))
  const signIn = async (email: string) => {
    const { devLink } = (await (await call("POST", "/api/auth/link", { body: { email } })).json()) as { devLink: string }
    const res = await call("POST", "/api/auth/verify", { body: { token: new URL(devLink).searchParams.get("signin") } })
    return res.headers.get("set-cookie")!.split(";")[0]!
  }
  const query = (over: Record<string, string | undefined> = {}) => new URLSearchParams(Object.entries({
    response_type: "code", client_id: APP, redirect_uri: BACK, code_challenge: challenge, code_challenge_method: "S256", state: "s t&1", resource: `${HOME}/mcp`, ...over
  }).filter((e): e is [string, string] => e[1] !== undefined)).toString()
  const ask = (cookie: string | undefined, over: Record<string, string | undefined> = {}) => call("GET", `/oauth/authorize?${query(over)}`, { cookie })
  const formOf = (html: string) => ({ request: /name="request" value="([^"]*)"/.exec(html)![1]!, proof: /name="proof" value="([^"]*)"/.exec(html)![1]! })
  const answer = (cookie: string | undefined, form: Record<string, string>, headers: Record<string, string> = { origin: HOME }) => call("POST", "/oauth/authorize", { cookie, form, headers })
  const token = (form: Record<string, string>, ip?: string) => call("POST", "/oauth/token", { form, ...(ip ? { ip } : {}) })
  /** The whole way through: consent page, a button, and the code exchanged. */
  const connect = async (cookie: string, decision = "allow", over: Record<string, string | undefined> = {}) => {
    const res = await answer(cookie, { ...formOf(await (await ask(cookie, over)).text()), decision })
    expect(res.status).toBe(303)
    const code = new URL(res.headers.get("location")!).searchParams.get("code")!
    const tokens = await token({ grant_type: "authorization_code", code, client_id: over.client_id ?? APP, redirect_uri: over.redirect_uri ?? BACK, code_verifier: verifier, resource: `${HOME}/mcp` })
    expect(tokens.status).toBe(200)
    return (await tokens.json()) as { access_token: string; refresh_token?: string; scope: string; token_type: string; expires_in: number }
  }
  const mcp = async (bearer: string | undefined, message: unknown, session?: string) =>
    call("POST", "/mcp", {
      body: message,
      headers: { accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...(session ? { "mcp-session-id": session } : {}) }
    })
  const assistant = async (bearer: string) => {
    const init = await mcp(bearer, { jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } })
    if (init.status !== 200) return { status: init.status, rpc: async () => { throw new Error("not connected") } }
    const session = init.headers.get("mcp-session-id")!
    await mcp(bearer, { jsonrpc: "2.0", method: "notifications/initialized" }, session)
    return { status: 200, session, rpc: async (method: string, params?: unknown) => (await (await mcp(bearer, { jsonrpc: "2.0", id: 1, method, params }, session)).json()) as { result: any } }
  }
  return { call, signIn, ask, formOf, answer, token, connect, mcp, assistant, query, fetched }
}
const errorOf = async (res: Response) => [res.status, ((await res.json()) as { error: string }).error]
const t = "2026-01-01T00:00:00.000Z"
const seed = (app: ReturnType<typeof makeApp>, cookie: string) => app.call("POST", "/api/posts/p1/sync", {
  cookie, body: { title: "Morning", order: ["b1"], ops: [{ opId: "o1", blockId: "b1", baseRev: 0, block: { id: "b1", type: "paragraph", rev: 0, activeId: "v1", variants: [{ id: "v1", content: [{ text: "Coffee first." }], source: "human", createdAt: t }] } }] }
})

describe("an assistant finding its way in", () => {
  it("is told by the 401 where to look, and both documents name this server", async () => {
    const app = makeApp()
    const none = await app.mcp(undefined, {})
    expect(none.status).toBe(401)
    expect(none.headers.get("www-authenticate")).toBe(`Bearer realm="pocketpress", resource_metadata="${HOME}/.well-known/oauth-protected-resource/mcp", scope="read suggest"`)
    for (const bad of ["ppat_nope", "ppoa_nope", "nope"]) {
      const res = await app.mcp(bad, {})
      expect(res.status).toBe(401)
      expect(res.headers.get("www-authenticate")).toContain('error="invalid_token"')
    }
    for (const path of ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource"]) {
      const res = await app.call("GET", path)
      expect(res.headers.get("content-type")).toContain("application/json")
      expect(await res.json()).toEqual({ resource: `${HOME}/mcp`, authorization_servers: [HOME], scopes_supported: ["read", "suggest"], bearer_methods_supported: ["header"], resource_name: "PocketPress" })
    }
    expect(await (await app.call("GET", "/.well-known/oauth-authorization-server")).json()).toEqual({
      issuer: HOME, authorization_endpoint: `${HOME}/oauth/authorize`, token_endpoint: `${HOME}/oauth/token`, scopes_supported: ["read", "suggest"], response_types_supported: ["code"],
      response_modes_supported: ["query"], grant_types_supported: ["authorization_code", "refresh_token"], token_endpoint_auth_methods_supported: ["none"], code_challenge_methods_supported: ["S256"],
      client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true
    })
  })

  it("a forged Host header can't change the addresses", async () => {
    const res = await makeApp().call("GET", "/.well-known/oauth-authorization-server", { headers: { host: "evil.test", "x-forwarded-host": "evil.test" } })
    expect(((await res.json()) as { issuer: string }).issuer).toBe(HOME)
  })

  it("is off over plain http, and then only personal tokens work, as before", async () => {
    const app = makeApp({ env: { PUBLIC_URL: "http://write.example.com" } })
    const cookie = await app.signIn("amy@example.com")
    for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-authorization-server", "/oauth/authorize"]) expect((await app.call("GET", path, { cookie })).status).toBe(404)
    expect((await app.token({ grant_type: "refresh_token", refresh_token: "x", client_id: APP })).status).toBe(404)
    expect((await app.mcp(undefined, {})).headers.get("www-authenticate")).toBe('Bearer realm="pocketpress"')
    const { token } = (await (await app.call("POST", "/api/tokens", { cookie, body: { name: "x" } })).json()) as { token: string }
    expect((await app.assistant(token)).status).toBe(200)
  })

  it.skipIf(!usingPostgres)("is off with a database and no PUBLIC_URL, where the Host header would have to be believed", async () => {
    const app = makeApp({ env: { PUBLIC_URL: "" } })
    expect((await app.call("GET", "/.well-known/oauth-authorization-server")).status).toBe(404)
  })
})

describe("connecting an app", () => {
  it("goes from the consent page to tokens that reach the writer's posts", async () => {
    const app = makeApp()
    const cookie = await app.signIn("amy@example.com")
    await seed(app, cookie)
    const page = await app.ask(cookie)
    expect(page.status).toBe(200)
    const html = await page.text()
    expect(html).toContain('<p class="host">assistant.test</p>')
    expect(html).toContain("It calls itself “<bdi>Helper</bdi>”")
    expect(html).toContain("amy@example.com")
    const res = await app.answer(cookie, { ...app.formOf(html), decision: "allow" })
    const to = new URL(res.headers.get("location")!)
    expect([res.status, to.origin + to.pathname, to.searchParams.get("state"), to.searchParams.get("iss"), res.headers.get("cache-control")]).toEqual([303, BACK, "s t&1", HOME, "no-store"])
    const exchange = { grant_type: "authorization_code", code: to.searchParams.get("code")!, client_id: APP, redirect_uri: BACK, code_verifier: verifier }
    const tokens = await app.token(exchange)
    expect([tokens.status, tokens.headers.get("cache-control")]).toEqual([200, "no-store"])
    const body = (await tokens.json()) as Record<string, string>
    expect(body).toEqual({ access_token: expect.stringMatching(/^ppoa_/), token_type: "Bearer", expires_in: 3600, refresh_token: expect.stringMatching(/^ppor_/), scope: "read suggest" })
    const bot = await app.assistant(body.access_token!)
    expect((await bot.rpc("tools/call", { name: "list_posts", arguments: {} })).result.structuredContent.posts[0].title).toBe("Morning")
    // The code again: refused, and what it made is over.
    expect(await errorOf(await app.token(exchange))).toEqual([400, "invalid_grant"])
    expect((await app.assistant(body.access_token!)).status).toBe(401)
  })

  it("does exactly what a personal token does: same tools, versions added, the writer's text still chosen", async () => {
    const app = makeApp()
    const cookie = await app.signIn("amy@example.com")
    await seed(app, cookie)
    const { token } = (await (await app.call("POST", "/api/tokens", { cookie, body: { name: "x" } })).json()) as { token: string }
    const personal = await app.assistant(token), connected = await app.assistant((await app.connect(cookie)).access_token)
    expect((await connected.rpc("tools/list")).result).toEqual((await personal.rpc("tools/list")).result)
    expect((await connected.rpc("tools/call", { name: "add_version", arguments: { postId: "p1", blockId: "b1", text: "Coffee, then words." } })).result.isError).toBe(false)
    const { blocks } = (await (await app.call("GET", "/api/posts/p1", { cookie })).json()) as { blocks: Array<{ activeId: string; variants: Array<{ source: string; content: unknown }> }> }
    expect(blocks[0]!.activeId).toBe("v1")
    expect(blocks[0]!.variants.map((v) => [v.source, v.content])).toEqual([["human", [{ text: "Coffee first." }]], ["ai", [{ text: "Coffee, then words." }]]])
    // It opens /mcp and nothing else.
    for (const path of ["/api/posts", "/api/account/export", "/api/tokens"]) expect((await app.call("GET", path, { headers: { authorization: `Bearer ${(await app.connect(cookie)).access_token}` } })).status).toBe(401)
  })

  it("the writer can allow reading only, and then nothing can be added", async () => {
    const app = makeApp()
    const cookie = await app.signIn("amy@example.com")
    await seed(app, cookie)
    const tokens = await app.connect(cookie, "read")
    expect(tokens.scope).toBe("read")
    const bot = await app.assistant(tokens.access_token)
    expect((await bot.rpc("tools/call", { name: "read_post", arguments: { postId: "p1" } })).result.structuredContent.title).toBe("Morning")
    const add = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "add_version", arguments: { postId: "p1", blockId: "b1", text: "No." } } }
    for (const message of [add, [add], { ...add, params: { name: "create_draft", arguments: { title: "x", blocks: [{ type: "paragraph", text: "x" }] } } }, { ...add, params: { name: "add_alternatives", arguments: { postId: "p1", blockId: "b1", phrase: "Coffee", options: ["Tea"] } } }]) {
      const res = await app.mcp(tokens.access_token, message, bot.session)
      expect(res.status).toBe(403)
      expect(res.headers.get("www-authenticate")).toContain('error="insufficient_scope"')
    }
    // Asking for more later doesn't widen it.
    const again = (await (await app.token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token!, client_id: APP, scope: "read suggest" })).json()) as { scope: string }
    expect(again.scope).toBe("read")
    const { blocks } = (await (await app.call("GET", "/api/posts/p1", { cookie })).json()) as { blocks: Array<{ variants: Array<unknown> }> }
    expect(blocks[0]!.variants).toHaveLength(1)
  })

  it("an app that asks only to read is offered only that", async () => {
    const app = makeApp()
    const cookie = await app.signIn("amy@example.com")
    const html = await (await app.ask(cookie, { scope: "read offline_access" })).text()
    expect(html).not.toContain("Add versions")
    expect(html).not.toContain("Allow reading only")
    expect((await app.connect(cookie, "allow", { scope: "read" })).scope).toBe("read")
  })

  it("Cancel tells the app no and makes nothing", async () => {
    const app = makeApp()
    const cookie = await app.signIn("amy@example.com")
    const res = await app.answer(cookie, { ...app.formOf(await (await app.ask(cookie)).text()), decision: "deny" })
    expect(res.headers.get("location")).toBe(`${BACK}?error=access_denied&state=s+t%261&iss=https%3A%2F%2Fpp.test`)
    expect(await (await app.call("GET", "/api/tokens", { cookie })).json()).toEqual([])
  })

  it("only an app that says it can use refresh tokens gets one", async () => {
    const app = makeApp({ site: () => document({ grant_types: undefined }) })
    expect((await app.connect(await app.signIn("amy@example.com"))).refresh_token).toBeUndefined()
  })

  it("refreshing replaces the tokens; an old one used again ends the connection", async () => {
    const app = makeApp()
    const cookie = await app.signIn("amy@example.com")
    const first = await app.connect(cookie)
    const refresh = (token: string, client_id = APP) => app.token({ grant_type: "refresh_token", refresh_token: token, client_id, resource: `${HOME}/mcp` })
    expect(await errorOf(await refresh(first.refresh_token!, "https://evil.test/c"))).toEqual([400, "invalid_grant"])
    const second = (await (await refresh(first.refresh_token!)).json()) as { access_token: string; refresh_token: string }
    expect([(await app.assistant(first.access_token)).status, (await app.assistant(second.access_token)).status]).toEqual([401, 200])
    expect(await errorOf(await refresh(first.refresh_token!))).toEqual([400, "invalid_grant"])
    expect((await app.assistant(second.access_token)).status).toBe(401)
    expect(await errorOf(await refresh(second.refresh_token))).toEqual([400, "invalid_grant"])
  })
})

describe("the consent page can't be tricked", () => {
  it("can't be framed, cached, scripted or compressed, and says where its form may lead", async () => {
    const app = makeApp()
    const cookie = await app.signIn("amy@example.com")
    for (const [over, target] of [[{}, "https://assistant.test"], [{ redirect_uri: "http://127.0.0.1:4567/cb" }, "http://127.0.0.1:4567"]] as const) {
      const { headers } = await app.ask(cookie, over)
      expect(headers.get("content-security-policy")).toMatch(new RegExp(`^default-src 'none'; style-src 'sha256-[^']+'; form-action 'self' ${target}; frame-ancestors 'none'; base-uri 'none'$`))
      expect([headers.get("x-frame-options"), headers.get("cache-control"), headers.get("referrer-policy")]).toEqual(["DENY", "no-store, no-transform", "same-origin"])
    }
  })

  it("shows the app's name as text it wrote itself, whatever is in it", async () => {
    const app = makeApp({ site: () => document({ client_name: `<script>alert(1)</script>"'\u202e Claude` }) })
    const html = await (await app.ask(await app.signIn("amy@example.com"))).text()
    expect(html).not.toContain("<script")
    expect(html).not.toContain("\u202e")
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;&quot;&#39; Claude")
    expect(html).toContain("Any app can use any name")
  })

  it("warns when the app is a program on the writer's own device", async () => {
    const app = makeApp()
    const html = await (await app.ask(await app.signIn("amy@example.com"), { redirect_uri: "http://127.0.0.1:4567/cb" })).text()
    expect(html).toContain("<strong>127.0.0.1:4567</strong>, a program on this device")
  })

  it("the session cookie alone is not consent: no proof, someone else's, a changed request or a late answer all fail", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const app = makeApp()
    const amy = await app.signIn("amy@example.com"), mallory = await app.signIn("mallory@example.com"), amyElsewhere = await app.signIn("amy@example.com")
    const good = app.formOf(await (await app.ask(amy)).text())
    const hers = app.formOf(await (await app.ask(mallory)).text())
    const changed = Buffer.from(Buffer.from(good.request, "base64url").toString().replaceAll("assistant.test/back", "evil.test/back")).toString("base64url")
    const stale = async (cookie: string | undefined, form: Record<string, string>) => {
      const res = await app.answer(cookie, form)
      expect([res.status, res.headers.get("location")]).toEqual([400, null])
    }
    await stale(amy, { decision: "allow" })
    await stale(amy, { ...good, proof: "", decision: "allow" })
    await stale(amy, { ...hers, decision: "allow" })
    await stale(amy, { ...good, request: changed, decision: "allow" })
    await stale(amyElsewhere, { ...good, decision: "allow" })
    await stale(undefined, { ...good, decision: "allow" })
    await stale(amy, { ...good, decision: "yes" })
    await stale(amy, good)
    vi.setSystemTime(Date.now() + 10 * 60_000 + 1)
    await stale(amy, { ...good, decision: "allow" })
    expect(await (await app.call("GET", "/api/tokens", { cookie: amy })).json()).toEqual([])
  })

  it("an answer sent by another site is refused, even with everything else right", async () => {
    const app = makeApp()
    const cookie = await app.signIn("amy@example.com")
    const form = { ...app.formOf(await (await app.ask(cookie)).text()), decision: "allow" }
    for (const origin of ["https://evil.test", "null", "https://pp.test.evil.test"]) expect((await app.answer(cookie, form, { origin })).status).toBe(403)
    expect((await app.answer(cookie, form)).status).toBe(303)
  })

  it("never sends anyone to an address that isn't the app's: no redirect, no link", async () => {
    const app = makeApp()
    const cookie = await app.signIn("amy@example.com")
    for (const redirect_uri of [undefined, "", "https://evil.test/", "https://assistant.test/back/", "https://assistant.test/back?next=https://evil.test", "http://127.0.0.1:1/other", "javascript:alert(1)", "//evil.test"]) {
      const res = await app.ask(cookie, { redirect_uri })
      expect([res.status, res.headers.get("location")], redirect_uri).toEqual([400, null])
      expect(await res.text()).not.toContain("Go back to")
    }
  })

  it("other mistakes offer a link back to the app, and never go there by themselves", async () => {
    const app = makeApp()
    const cookie = await app.signIn("amy@example.com")
    for (const [over, error] of [
      [{ response_type: "token" }, "unsupported_response_type"], [{ response_type: undefined }, "unsupported_response_type"],
      [{ code_challenge: undefined }, "invalid_request"], [{ code_challenge: "short" }, "invalid_request"], [{ code_challenge_method: undefined }, "invalid_request"], [{ code_challenge_method: "plain" }, "invalid_request"],
      [{ resource: "https://other.test/mcp" }, "invalid_target"], [{ resource: HOME }, "invalid_target"], [{ resource: "nonsense" }, "invalid_target"], [{ resource: `${HOME}/mcp#x` }, "invalid_target"], [{ scope: "publish" }, "invalid_scope"]
    ] as const) {
      const res = await app.ask(cookie, over)
      expect([res.status, res.headers.get("location")], error).toEqual([400, null])
      const html = await res.text()
      expect(html).toContain(`href="${BACK}?error=${error}&amp;state=s+t%261&amp;iss=https%3A%2F%2Fpp.test"`)
      expect(html).not.toContain('name="proof"')
    }
  })

  it("refuses ids that aren't an app's web address, and its own", async () => {
    const app = makeApp()
    const cookie = await app.signIn("amy@example.com")
    for (const client_id of [undefined, "abc", "http://assistant.test/c", "https://127.0.0.1/c", "https://localhost/c", "https://pp.test/c", "https://assistant.test/"]) expect((await app.ask(cookie, { client_id })).status, client_id).toBe(400)
    expect((await app.call("GET", `/oauth/authorize?${app.query()}&client_id=${encodeURIComponent("https://evil.test/c")}`, { cookie })).status).toBe(400)
    expect((await app.call("GET", `/oauth/authorize?${app.query({ state: "x".repeat(9000) })}`, { cookie })).status).toBe(400)
    expect(app.fetched).toEqual([])
  })

  it("an app that can't be read gets a page, not a redirect", async () => {
    let site: unknown = new ClientRefused("we couldn't reach its site", true)
    const app = makeApp({ site: () => site })
    const cookie = await app.signIn("amy@example.com")
    expect((await app.ask(cookie)).status).toBe(503)
    for (site of ["{", document({ client_id: "https://someone.test/else" }), document({ redirect_uris: [] }), new Error("boom")]) {
      const res = await app.ask(cookie)
      expect([400, 503]).toContain(res.status)
      expect(res.headers.get("location")).toBeNull()
    }
  })
})

describe("who can connect an app", () => {
  it("someone signed out is sent to sign in first, and nothing is fetched for them", async () => {
    const app = makeApp()
    const res = await app.ask(undefined)
    expect(res.status).toBe(303)
    const to = new URL(res.headers.get("location")!, HOME)
    expect([to.origin, to.pathname, to.searchParams.get("connect")]).toEqual([HOME, "/", app.query()])
    expect(app.fetched).toEqual([])
  })

  it("nobody through god mode: not the page, not the answer, not disconnecting", async () => {
    const app = makeApp()
    const amy = await app.signIn("amy@example.com"), owner = await app.signIn(OWNER)
    await app.connect(amy)
    const [mine] = (await (await app.call("GET", "/api/tokens", { cookie: amy })).json()) as Array<{ tokenId: string }>
    const ghost = (await app.call("POST", "/api/admin/ghost", { cookie: owner, body: { email: "amy@example.com" } })).headers.get("set-cookie")!.split(";")[0]!
    const page = await app.ask(ghost)
    expect(page.status).toBe(403)
    expect(await page.text()).not.toContain('name="proof"')
    expect((await app.answer(ghost, { request: "x", proof: "x", decision: "allow" })).status).toBe(403)
    expect((await app.call("DELETE", `/api/tokens/${mine!.tokenId}`, { cookie: ghost })).status).toBe(403)
    expect((await (await app.call("GET", "/api/tokens", { cookie: amy })).json())).toHaveLength(1)
  })

  it("nobody while AI is off, and it also rests what's already connected", async () => {
    const app = makeApp()
    const cookie = await app.signIn("amy@example.com")
    const form = { ...app.formOf(await (await app.ask(cookie)).text()), decision: "allow" }
    const { access_token } = await app.connect(cookie)
    await app.call("PUT", "/api/settings", { cookie, body: { ai: false } })
    expect([(await app.ask(cookie)).status, (await app.answer(cookie, form)).status, (await app.assistant(access_token)).status]).toEqual([403, 403, 401])
    await app.call("PUT", "/api/settings", { cookie, body: { ai: true } })
    expect((await app.assistant(access_token)).status).toBe(200)
  })

  it("nobody past the limit on connected apps", async () => {
    const app = makeApp()
    const cookie = await app.signIn("amy@example.com")
    for (let i = 0; i < MAX_CONNECTIONS; i++) await app.connect(cookie)
    expect((await app.ask(cookie)).status).toBe(409)
  })
})

describe("seeing and ending connections", () => {
  it("lists apps beside tokens with their site, and Disconnect stops them at once", async () => {
    const app = makeApp()
    const amy = await app.signIn("amy@example.com"), bo = await app.signIn("bo@example.com")
    await app.call("POST", "/api/tokens", { cookie: amy, body: { name: "Laptop" } })
    const { access_token } = await app.connect(amy, "read")
    await app.assistant(access_token)
    const list = (await (await app.call("GET", "/api/tokens", { cookie: amy })).json()) as Array<{ tokenId: string; name: string; app?: unknown; lastUsedAt?: string }>
    const connected = list.find((x) => x.name === "Helper")!
    expect(connected).toEqual({ tokenId: expect.stringMatching(/^con_/), name: "Helper", createdAt: expect.any(String), lastUsedAt: expect.any(String), app: { host: "assistant.test", suggests: false } })
    expect(list.find((x) => x.name === "Laptop")!.app).toBeUndefined()
    await app.call("DELETE", `/api/tokens/${connected.tokenId}`, { cookie: bo })
    expect((await app.assistant(access_token)).status).toBe(200)
    expect((await app.call("DELETE", `/api/tokens/${connected.tokenId}`, { cookie: amy })).status).toBe(204)
    expect((await app.assistant(access_token)).status).toBe(401)
  })

  it("the account download names them without any secret, and deleting the account ends them", async () => {
    const app = makeApp()
    const cookie = await app.signIn("amy@example.com")
    const { access_token, refresh_token } = await app.connect(cookie)
    const text = await (await app.call("GET", "/api/account/export", { cookie })).text()
    expect((JSON.parse(text) as { assistantConnections: unknown }).assistantConnections).toEqual([{ connectionId: expect.any(String), name: "Helper", clientId: APP, scopes: ["read", "suggest"], createdAt: expect.any(String) }])
    expect(text).not.toMatch(/ppo[arc]_|hash/i)
    expect((await app.call("POST", "/api/account/delete", { cookie, body: { confirm: "amy@example.com" } })).status).toBe(204)
    expect((await app.assistant(access_token)).status).toBe(401)
    expect(await errorOf(await app.token({ grant_type: "refresh_token", refresh_token: refresh_token!, client_id: APP }))).toEqual([400, "invalid_grant"])
  })
})

describe("the token endpoint under abuse", () => {
  it("answers every malformed request with a 4xx and an OAuth error", async () => {
    const app = makeApp()
    const grant = { grant_type: "authorization_code", client_id: APP, code: "ppoc_x", code_verifier: verifier }
    const without = (k: string) => Object.fromEntries(Object.entries(grant).filter(([key]) => key !== k))
    for (const [form, error] of [
      ["", "invalid_request"], ["%%%=%", "invalid_request"], [without("grant_type"), "invalid_request"], [without("client_id"), "invalid_request"], [without("code"), "invalid_request"], [without("code_verifier"), "invalid_request"],
      [{ grant_type: "refresh_token", client_id: APP }, "invalid_request"], [{ ...grant, grant_type: "password" }, "unsupported_grant_type"], [{ ...grant, resource: "https://other.test/mcp" }, "invalid_target"], [{ ...grant, resource: "::" }, "invalid_target"],
      [grant, "invalid_grant"], [{ ...grant, code: "\u0000" }, "invalid_grant"], [{ ...grant, client_id: "\u0000", code: "é".repeat(5000) }, "invalid_grant"], [{ grant_type: "refresh_token", client_id: APP, refresh_token: "\u0000" }, "invalid_grant"],
      [{ grant_type: "refresh_token", client_id: APP, refresh_token: "x", scope: "publish" }, "invalid_scope"], [`${new URLSearchParams(grant)}&code=ppoc_y`, "invalid_request"]
    ] as const) expect(await errorOf(await app.call("POST", "/oauth/token", { form })), JSON.stringify(form)).toEqual([400, error])
    expect(await errorOf(await app.call("POST", "/oauth/token", { body: grant }))).toEqual([400, "invalid_request"])
    expect(await errorOf(await app.call("POST", "/oauth/token"))).toEqual([400, "invalid_request"])
    expect(await errorOf(await app.token({ ...grant, client_secret: "x" }))).toEqual([401, "invalid_client"])
    expect(await errorOf(await app.call("POST", "/oauth/token", { form: grant, headers: { authorization: "Basic eDp5" } }))).toEqual([401, "invalid_client"])
    const huge = await app.token({ ...grant, code: "x".repeat(100_000) })
    expect([huge.status >= 400, huge.status < 500]).toEqual([true, true])
    expect((await app.call("POST", "/oauth/token", { form: grant, headers: { origin: "https://evil.test" } })).status).toBe(403)
  })

  it("someone guessing codes is stopped, and an honest app elsewhere isn't", async () => {
    const app = makeApp()
    const cookie = await app.signIn("amy@example.com")
    const guess = (ip: string) => app.token({ grant_type: "authorization_code", client_id: APP, code: "ppoc_guess", code_verifier: verifier }, ip)
    for (let i = 0; i < OAUTH_LIMITS.tokenFailures; i++) expect((await guess("6.6.6.6")).status).toBe(400)
    const blocked = await guess("6.6.6.6")
    expect(blocked.status).toBe(429)
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0)
    expect((await app.connect(cookie)).token_type).toBe("Bearer")
  })

  it("even correct requests from one address are bounded", async () => {
    const app = makeApp()
    let { refresh_token } = await app.connect(await app.signIn("amy@example.com"))
    let good = 0, last = 200
    for (let i = 0; i < OAUTH_LIMITS.token + 1; i++) {
      const res = await app.token({ grant_type: "refresh_token", client_id: APP, refresh_token: refresh_token! }, "7.7.7.7")
      last = res.status
      if (last !== 200) break
      good++
      refresh_token = ((await res.json()) as { refresh_token: string }).refresh_token
    }
    expect([good, last]).toEqual([OAUTH_LIMITS.token, 429])
  }, 30_000)
})

describe("the other new addresses under abuse", () => {
  it("one address asking for the metadata over and over is slowed down, alone", async () => {
    const app = makeApp()
    const paths = ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-authorization-server"]
    for (let i = 0; i < OAUTH_LIMITS.metadata; i++) await app.call("GET", paths[i % 3]!, { ip: "6.6.6.6" })
    for (const path of paths) expect([(await app.call("GET", path, { ip: "6.6.6.6" })).status, (await app.call("GET", path, { ip: "2.2.2.2" })).status]).toEqual([429, 200])
  })

  it("one address opening or answering the consent page over and over is slowed down, alone", async () => {
    const app = makeApp()
    for (let i = 0; i < OAUTH_LIMITS.authorize; i++) await app.call(i % 2 ? "GET" : "POST", "/oauth/authorize", { ip: "6.6.6.6" })
    const path = `/oauth/authorize?${app.query()}`
    expect([(await app.call("GET", path, { ip: "6.6.6.6" })).status, (await app.call("POST", "/oauth/authorize", { ip: "6.6.6.6" })).status, (await app.call("GET", path, { ip: "2.2.2.2" })).status]).toEqual([429, 429, 303])
  })

  it("one account can't make the server open address after address, and a known app isn't fetched again", async () => {
    const app = makeApp()
    const amy = await app.signIn("amy@example.com"), bo = await app.signIn("bo@example.com")
    for (let i = 0; i < 3; i++) await app.ask(amy)
    expect(app.fetched).toEqual([APP])
    const open = (cookie: string, i: number) => app.ask(cookie, { client_id: `https://assistant.test/${i}` })
    for (let i = 1; i < OAUTH_LIMITS.fetches; i++) expect((await open(amy, i)).status).toBe(200)
    expect([(await open(amy, 999)).status, (await open(bo, 999)).status, app.fetched.length]).toEqual([429, 200, OAUTH_LIMITS.fetches + 1])
  })

  it("an assistant connected this way shares the account's limit on calls", async () => {
    const app = makeApp({ env: { MCP_CALLS_PER_MINUTE: "3" } })
    const { access_token } = await app.connect(await app.signIn("amy@example.com"))
    const statuses = []
    for (let i = 0; i < 4; i++) statuses.push((await app.mcp(access_token, { jsonrpc: "2.0", id: 1, method: "ping" })).status)
    expect(statuses.filter((s) => s === 429)).toHaveLength(1)
  })
})

it("there is no permission beyond reading and suggesting", () => expect(ALL_SCOPES).toEqual(["read", "suggest"]))
