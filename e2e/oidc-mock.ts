import { createHash, generateKeyPairSync, sign } from "node:crypto"
import { createServer, type Server } from "node:http"

/**
 * A stand-in for Google/Apple's OpenID Connect servers: discovery, an authorize page that approves
 * at once as `user`, a token endpoint that checks PKCE and the client secret, and signing keys.
 * Used by the API tests and the e2e tests; nothing here talks to a real provider.
 */
export interface MockUser { email: string; verified: boolean | "true" | "false" }

export class OidcMock {
  user: MockUser = { email: "amy@example.com", verified: true }
  /** Misbehaviours for the negative tests. */
  fault: "nonce" | "audience" | "algorithm" | "signature" | "expired" | null = null
  readonly clientSecret = "mock-secret"
  /** Decides whether the client secret sent to the token endpoint is right (Apple's is a signed JWT). */
  acceptSecret: (secret: string) => boolean = (s) => s === this.clientSecret
  readonly kid = "mock-key-1"
  private keys = generateKeyPairSync("rsa", { modulusLength: 2048 })
  private other = generateKeyPairSync("rsa", { modulusLength: 2048 })
  private codes = new Map<string, { nonce: string; challenge: string; clientId: string; email: MockUser }>()
  private server: Server | null = null
  url = ""
  /** Authorize requests seen, for assertions. */
  authorizeRequests: Array<URLSearchParams> = []

  static async start(): Promise<OidcMock> {
    const m = new OidcMock()
    m.server = createServer((req, res) => void m.handle(req, res))
    await new Promise<void>((r) => m.server!.listen(0, "127.0.0.1", () => r()))
    m.url = `http://127.0.0.1:${(m.server!.address() as { port: number }).port}`
    return m
  }

  async stop() {
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()))
  }

  private idToken(clientId: string, nonce: string, user: MockUser) {
    const now = Math.floor(Date.now() / 1000)
    const b = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url")
    const header = b({ alg: this.fault === "algorithm" ? "HS256" : "RS256", kid: this.kid, typ: "JWT" })
    const body = b({
      iss: this.url, aud: this.fault === "audience" ? "someone-else" : clientId, sub: `sub-${user.email}`,
      email: user.email, email_verified: user.verified, nonce: this.fault === "nonce" ? "forged" : nonce,
      iat: now, exp: this.fault === "expired" ? now - 3600 : now + 600
    })
    const key = this.fault === "signature" ? this.other.privateKey : this.keys.privateKey
    return `${header}.${body}.${sign("sha256", Buffer.from(`${header}.${body}`), key).toString("base64url")}`
  }

  private async handle(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) {
    const url = new URL(req.url ?? "/", this.url)
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" })
      res.end(JSON.stringify(body))
    }
    if (url.pathname === "/.well-known/openid-configuration") {
      return json(200, {
        issuer: this.url, authorization_endpoint: `${this.url}/authorize`, token_endpoint: `${this.url}/token`, jwks_uri: `${this.url}/jwks`
      })
    }
    if (url.pathname === "/jwks") {
      return json(200, { keys: [{ ...this.keys.publicKey.export({ format: "jwk" }), kid: this.kid, alg: "RS256", use: "sig" }] })
    }
    if (url.pathname === "/authorize") {
      this.authorizeRequests.push(url.searchParams)
      const q = url.searchParams
      const code = `code-${this.codes.size + 1}-${Math.random().toString(36).slice(2)}`
      this.codes.set(code, { nonce: q.get("nonce") ?? "", challenge: q.get("code_challenge") ?? "", clientId: q.get("client_id") ?? "", email: this.user })
      const target = new URL(q.get("redirect_uri")!)
      if (q.get("response_mode") === "form_post") {
        res.writeHead(200, { "content-type": "text/html" })
        return res.end(`<form id=f method=post action="${target}"><input name=code value="${code}"><input name=state value="${q.get("state")}"></form><script>f.submit()</script>`)
      }
      target.searchParams.set("code", code)
      target.searchParams.set("state", q.get("state")!)
      res.writeHead(302, { location: target.toString() })
      return res.end()
    }
    if (url.pathname === "/token" && req.method === "POST") {
      let raw = ""
      for await (const chunk of req) raw += chunk
      const f = new URLSearchParams(raw)
      const entry = this.codes.get(f.get("code") ?? "")
      this.codes.delete(f.get("code") ?? "")
      const pkce = entry && createHash("sha256").update(f.get("code_verifier") ?? "").digest("base64url") === entry.challenge
      if (!entry || !pkce || !this.acceptSecret(f.get("client_secret") ?? "") || f.get("client_id") !== entry.clientId) {
        return json(400, { error: "invalid_grant" })
      }
      return json(200, { access_token: "unused", token_type: "Bearer", id_token: this.idToken(entry.clientId, entry.nonce, entry.email) })
    }
    res.writeHead(404)
    res.end()
  }
}
