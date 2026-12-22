import { Resolver } from "node:dns/promises"
import type { ClientRequest, IncomingMessage } from "node:http"
import { request as httpsRequest, type RequestOptions } from "node:https"
import { BlockList, isIP, isIPv4 } from "node:net"
import { Gate } from "./limits.ts"

/**
 * Who an assistant app says it is: a small JSON document at a web address the app chose, which is
 * also its id (draft-ietf-oauth-client-id-metadata-document-03, "CIMD"). Reading it means our server
 * opens an address a stranger picked, so everything here assumes the address is hostile.
 */
export interface ClientDocument {
  readonly clientId: string
  /** The app's own claim, cleaned for display. Never proof of anything. */
  readonly name: string
  readonly redirectUris: ReadonlyArray<string>
  readonly refresh: boolean
}

/** `transient`: trying again may work (the network, a slow server). Otherwise the app itself is at fault. */
export class ClientRefused extends Error {
  readonly transient: boolean
  constructor(message: string, transient = false) {
    super(message)
    this.transient = transient
  }
}

/** The draft's recommended most. */
export const MAX_DOCUMENT_BYTES = 5 * 1024
export const FETCH_TIMEOUT_MS = 5_000
const MAX_NAME = 60

/** Every range that isn't the public internet (RFC 6890 and its registries). IPv6 is the other way round: only global unicast is allowed, minus the exceptions in it. */
const special4 = new BlockList()
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.31.196.0", 24], ["192.52.193.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["192.175.48.0", 24], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4]
] as const) special4.addSubnet(net, bits, "ipv4")
const global6 = new BlockList()
global6.addSubnet("2000::", 3, "ipv6")
const special6 = new BlockList()
// Protocol assignments (Teredo among them), documentation, and 6to4, which hides an IPv4 address inside.
for (const [net, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["2620:4f:8000::", 48], ["3fff::", 20]] as const) special6.addSubnet(net, bits, "ipv6")

export const isPublicAddress = (address: string): boolean => {
  if (isIPv4(address)) return !special4.check(address, "ipv4")
  return isIP(address) === 6 && !address.includes("%") && global6.check(address, "ipv6") && !special6.check(address, "ipv6")
}

/**
 * An app's id: https, a real host name on the usual port, a path, and written the one way a browser
 * would write it, so no two readers can disagree about where it points.
 */
export const parseClientId = (raw: string): URL | undefined => {
  if (raw.length > 500 || !raw.startsWith("https://")) return undefined
  const url = URL.parse(raw)
  if (!url || url.href !== raw || url.username || url.password || url.port || raw.includes("#") || url.pathname === "/") return undefined
  // A plain dotted name: no IP address, no bare "localhost" or "metadata".
  return /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/.test(url.hostname) && isIP(url.hostname) === 0 ? url : undefined
}

const LOOPBACK = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?(\/[!-~]*)?$/
/** An app on the writer's own device, listening on a port it picks each time. */
export const isLoopback = (uri: string) => LOOPBACK.test(uri)

/** Where an app may be sent back to: https, or the writer's own device (the MCP specification allows nothing else). */
const usableRedirect = (uri: unknown): uri is string => {
  if (typeof uri !== "string" || uri.length > 2000 || !/^[!-~]+$/.test(uri) || /[#\\]/.test(uri)) return false
  const url = URL.parse(uri)
  if (!url || url.username || url.password) return false
  return isLoopback(uri) || (uri.startsWith("https://") && /^[a-z0-9.-]+$/.test(url.hostname))
}

/**
 * The address must be one the app registered, character for character. The one exception is the port
 * of an app on the writer's own device: it can't know the port in advance, so OAuth 2.1 requires
 * servers to accept any (section 8.4.2; also RFC 8252 section 7.3 and RFC 9700 section 4.1.3).
 */
export const redirectAllowed = (registered: ReadonlyArray<string>, uri: string): boolean => {
  if (!usableRedirect(uri)) return false
  if (registered.includes(uri)) return true
  const asked = LOOPBACK.exec(uri)
  return asked !== null && registered.some((r) => {
    const known = LOOPBACK.exec(r)
    return known !== null && known[1] === asked[1] && (known[3] ?? "") === (asked[3] ?? "")
  })
}

/** Text a stranger wrote, made safe to show on one line: no control, invisible or direction-changing characters, and short. */
export const cleanName = (raw: unknown): string =>
  typeof raw !== "string" ? "" : [...raw.slice(0, 1000).replace(/[\p{C}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim()].slice(0, MAX_NAME).join("")

const strings = (v: unknown): ReadonlyArray<string> | undefined => (Array.isArray(v) && v.every((x) => typeof x === "string") ? v : undefined)

/** Check a document against the draft, and keep only what we use. */
export const readDocument = (clientId: string, text: string): ClientDocument => {
  let doc: Record<string, unknown>
  try { doc = JSON.parse(text) } catch { throw new ClientRefused("its description isn't valid JSON") }
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) throw new ClientRefused("its description isn't valid")
  if (doc.client_id !== clientId) throw new ClientRefused("its description belongs to a different app")
  if ("client_secret" in doc || "client_secret_expires_at" in doc) throw new ClientRefused("its description contains a secret")
  const name = cleanName(doc.client_name)
  if (!name) throw new ClientRefused("its description has no name")
  // Lists left out mean OAuth's defaults: a code, and no refresh tokens (RFC 7591).
  const grants = doc.grant_types === undefined ? ["authorization_code"] : strings(doc.grant_types)
  const responses = doc.response_types === undefined ? ["code"] : strings(doc.response_types)
  if (!grants?.includes("authorization_code") || !responses?.includes("code")) throw new ClientRefused("it doesn't connect in a way we support")
  // We only know apps by their address, so an app that insists on proving itself with a key can't connect yet.
  const methods = doc.token_endpoint_auth_methods_supported ?? (doc.token_endpoint_auth_method === undefined ? ["none"] : [doc.token_endpoint_auth_method])
  if (!strings(methods)?.includes("none")) throw new ClientRefused("it needs a kind of sign-in we don't support")
  const redirectUris = (strings(doc.redirect_uris) ?? []).slice(0, 50).filter(usableRedirect)
  if (redirectUris.length === 0) throw new ClientRefused("it doesn't say where to send you back to")
  return { clientId, name, redirectUris, refresh: grants.includes("refresh_token") }
}

export interface FetchDeps {
  readonly resolve: (host: string, signal: AbortSignal) => Promise<ReadonlyArray<string>>
  readonly request: (options: RequestOptions, onResponse: (res: IncomingMessage) => void) => ClientRequest
  readonly timeoutMs: number
}

/** Asks DNS directly. (dns.lookup would use one of the few threads that also hash passwords, and can't be given up on.) */
const resolveHost: FetchDeps["resolve"] = async (host, signal) => {
  const dns = new Resolver({ timeout: 2_000, tries: 2 })
  signal.addEventListener("abort", () => dns.cancel(), { once: true })
  const answers = await Promise.allSettled([dns.resolve4(host), dns.resolve6(host)])
  return answers.flatMap((a) => (a.status === "fulfilled" ? a.value : []))
}
// Looked up at call time, so the e2e tests can stand in for the internet (e2e/fake-assistant.mjs).
const realDeps: FetchDeps = { resolve: resolveHost, request: (o, cb) => httpsRequest(o, cb), timeoutMs: FETCH_TIMEOUT_MS }

export interface Fetched { readonly text: string; readonly cacheControl: string }

/**
 * Read the document at an app's address. The name is resolved once, every answer must be public, and
 * the connection is made to those very answers, so DNS can't say one thing to the check and another to
 * the connection. Redirects aren't followed. The whole thing has one deadline and a size limit.
 */
export const fetchDocument = async (clientId: string, deps: FetchDeps = realDeps): Promise<Fetched> => {
  const url = parseClientId(clientId)
  if (!url) throw new ClientRefused("its address isn't one we accept")
  const deadline = AbortSignal.timeout(deps.timeoutMs)
  const tooSlow = new Promise<never>((_, reject) => deadline.addEventListener("abort", () => reject(new ClientRefused("its site took too long to answer", true)), { once: true }))
  tooSlow.catch(() => {})
  const addresses = await Promise.race([deps.resolve(url.hostname, deadline), tooSlow])
  if (addresses.length === 0) throw new ClientRefused("we couldn't find its site", true)
  if (!addresses.every(isPublicAddress)) throw new ClientRefused("its address isn't on the public internet")
  const pinned = addresses.map((address) => ({ address, family: isIPv4(address) ? 4 : 6 }))

  const read = new Promise<Fetched>((resolve, reject) => {
    const unreachable = () => reject(new ClientRefused("we couldn't reach its site", true))
    const req = deps.request({
      protocol: "https:", hostname: url.hostname, port: 443, path: url.pathname + url.search, method: "GET", agent: false, signal: deadline,
      rejectUnauthorized: true, maxHeaderSize: 16 * 1024,
      headers: { accept: "application/json", "accept-encoding": "identity", "user-agent": "PocketPress" },
      lookup: ((_host: string, options: { all?: boolean }, cb: (e: null, a: unknown, family?: number) => void) =>
        options.all ? cb(null, pinned) : cb(null, pinned[0]!.address, pinned[0]!.family)) as NonNullable<RequestOptions["lookup"]>
    }, (res) => {
      const refuse = (message: string, transient = false) => { reject(new ClientRefused(message, transient)); req.destroy() }
      const status = res.statusCode ?? 0
      if (status !== 200) return refuse("its description isn't where it should be", status === 429 || status >= 500)
      const type = (res.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase()
      if (!/^application\/([a-z0-9.!#$&^_-]+\+)?json$/.test(type)) return refuse("its description isn't JSON")
      if ((res.headers["content-encoding"] ?? "identity") !== "identity") return refuse("its description is compressed")
      const chunks: Array<Buffer> = []
      let size = 0
      res.on("data", (chunk: Buffer) => {
        size += chunk.length
        if (size > MAX_DOCUMENT_BYTES) return refuse("its description is too long")
        chunks.push(chunk)
      })
      res.on("error", unreachable)
      res.on("end", () => (res.complete ? resolve({ text: Buffer.concat(chunks).toString("utf8"), cacheControl: res.headers["cache-control"] ?? "" }) : unreachable()))
    })
    req.on("error", unreachable)
    req.end()
  })
  return Promise.race([read, tooSlow])
}

const MINUTE = 60_000
const MAX_CACHED = 200
/** How long to believe a document: what its site says, within a minute and an hour. 0 for no-store. */
const freshFor = (cacheControl: string) => {
  if (/\bno-store\b/i.test(cacheControl)) return 0
  if (/\bno-cache\b/i.test(cacheControl)) return MINUTE
  const age = /\bmax-age=(\d{1,9})\b/i.exec(cacheControl)
  return age ? Math.min(60 * MINUTE, Math.max(MINUTE, Number(age[1]) * 1000)) : 5 * MINUTE
}

/** Documents by app address, cached. At most three are fetched at once, and a short line waits. Failures are never cached. */
export const makeClientDirectory = (fetcher: (clientId: string) => Promise<Fetched>) => {
  const cache = new Map<string, { readonly document: ClientDocument; readonly freshUntil: number; readonly fetchedAt: number }>()
  const gate = new Gate(3, 12)
  return {
    cached: (clientId: string): ClientDocument | undefined => {
      const hit = cache.get(clientId)
      return hit && hit.freshUntil > Date.now() ? hit.document : undefined
    },
    fetch: async (clientId: string): Promise<ClientDocument> => {
      try {
        const { text, cacheControl } = await gate.run(() => fetcher(clientId))
        const document = readDocument(clientId, text)
        const now = Date.now(), fresh = freshFor(cacheControl)
        cache.delete(clientId)
        if (fresh > 0) cache.set(clientId, { document, freshUntil: now + fresh, fetchedAt: now })
        if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!)
        return document
      } catch (e) {
        const refused = e instanceof ClientRefused ? e : new ClientRefused("we couldn't read about it just now", true)
        const known = cache.get(clientId)
        // Their site being down for a moment doesn't make an app we read about today a stranger.
        if (refused.transient && known && Date.now() - known.fetchedAt < 24 * 60 * MINUTE) return known.document
        if (!refused.transient) cache.delete(clientId)
        throw refused
      }
    }
  }
}
