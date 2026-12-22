import { createServer, request as httpRequest, type RequestListener, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  cleanName, ClientRefused, type FetchDeps, fetchDocument, isPublicAddress, makeClientDirectory, MAX_DOCUMENT_BYTES, parseClientId, readDocument, redirectAllowed
} from "../src/clientMetadata.ts"

const APP = "https://assistant.test/client.json"
const doc = (over: Record<string, unknown> = {}) => JSON.stringify({ client_id: APP, client_name: "Helper", redirect_uris: ["https://assistant.test/back"], ...over })

const servers: Array<Server> = []
afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => { s.closeAllConnections(); s.close(r) })))
})
/** A site on this machine standing in for the app's. `lookups` records where the connection was told to go. */
const site = async (listener: RequestListener, dns: ReadonlyArray<string> = ["93.184.215.14"], timeoutMs = 2000) => {
  const server = createServer(listener)
  servers.push(server)
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
  const seen = { requests: 0, resolves: 0, lookups: [] as Array<unknown> }
  const deps: FetchDeps = {
    timeoutMs,
    resolve: async () => { seen.resolves++; return dns },
    request: (options, onResponse) => {
      seen.requests++
      options.lookup!("assistant.test", { all: true }, ((_: unknown, to: unknown) => seen.lookups.push(to)) as never)
      const { lookup: _l, protocol: _p, ...rest } = options
      return httpRequest({ ...rest, protocol: "http:", hostname: "127.0.0.1", port: (server.address() as AddressInfo).port }, onResponse)
    }
  }
  return { deps, seen }
}
const json: RequestListener = (_req, res) => { res.setHeader("content-type", "application/json"); res.end(doc()) }
const refusal = async (p: Promise<unknown>) => {
  const e = await p.then(() => undefined, (e: unknown) => e)
  expect(e).toBeInstanceOf(ClientRefused)
  return { message: (e as ClientRefused).message, transient: (e as ClientRefused).transient }
}

describe("which addresses the server will open", () => {
  it("knows every private, loopback, link-local and otherwise special address", () => {
    for (const a of [
      "0.0.0.0", "10.1.2.3", "100.64.0.1", "127.0.0.1", "127.255.255.254", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.0.0.1", "192.0.2.1", "192.88.99.1", "192.168.1.1", "198.18.0.1",
      "198.51.100.7", "203.0.113.7", "224.0.0.1", "240.0.0.1", "255.255.255.255",
      "::", "::1", "::ffff:127.0.0.1", "::ffff:93.184.215.14", "64:ff9b::7f00:1", "100::1", "fc00::1", "fd12:3456::1", "fe80::1", "fe80::1%eth0", "ff02::1", "2001::1", "2001:db8::1", "2002:7f00:1::1", "3fff::1",
      "", "nonsense", "1.2.3", "2130706433"
    ]) expect(isPublicAddress(a), a).toBe(false)
    for (const a of ["93.184.215.14", "1.1.1.1", "172.32.0.1", "100.128.0.1", "2606:4700:4700::1111", "2a00:1450:4001:80e::200e"]) expect(isPublicAddress(a), a).toBe(true)
  })

  it("accepts only a plain https address with a host name and a path", () => {
    for (const a of [
      "http://assistant.test/client.json", "https://assistant.test", "https://assistant.test/", "https://assistant.test:8443/c", "https://assistant.test:443/c", "https://user@assistant.test/c", "https://u:p@assistant.test/c",
      "https://assistant.test/c#x", "https://assistant.test/a/../c", "https://assistant.test/%2e%2e/c", "https://assistant.test/./c", "HTTPS://assistant.test/c", "https://ASSISTANT.test/c", "https://assistant.test\\@evil.test/c",
      "https://127.0.0.1/c", "https://2130706433/c", "https://0x7f.1/c", "https://[::1]/c", "https://[::ffff:7f00:1]/c", "https://localhost/c", "https://metadata/c", "https://assistant.test./c", "https://a;b.test/c",
      "https:/assistant.test/c", " https://assistant.test/c", "https://assistant.test/c\n", "file:///etc/passwd", "javascript:alert(1)", "", `https://assistant.test/${"a".repeat(500)}`
    ]) expect(parseClientId(a), a).toBeUndefined()
    expect(parseClientId(APP)?.hostname).toBe("assistant.test")
    expect(parseClientId("https://xn--80ak6aa92e.com/c?v=1")?.hostname).toBe("xn--80ak6aa92e.com")
  })

  it("never connects when a name leads somewhere private, even if only one of its answers does", async () => {
    for (const dns of [["127.0.0.1"], ["169.254.169.254"], ["10.0.0.5"], ["::1"], ["fd00::1"], ["93.184.215.14", "192.168.0.1"], ["93.184.215.14", "::ffff:10.0.0.1"]]) {
      const { deps, seen } = await site(json, dns)
      expect(await refusal(fetchDocument(APP, deps))).toEqual({ message: "its address isn't on the public internet", transient: false })
      expect(seen.requests).toBe(0)
    }
  })

  it("connects to the very addresses it checked, so a second DNS answer can't redirect it", async () => {
    const { deps, seen } = await site(json, ["93.184.215.14", "2606:4700::1111"])
    expect((await fetchDocument(APP, deps)).text).toBe(doc())
    expect(seen).toEqual({ requests: 1, resolves: 1, lookups: [[{ address: "93.184.215.14", family: 4 }, { address: "2606:4700::1111", family: 6 }]] })
  })

  it("the real one doesn't reach this machine by any name for it", async () => {
    for (const host of ["https://localhost/c", "https://127.0.0.1/c", "https://[::1]/c"]) expect((await refusal(fetchDocument(host))).message).toBe("its address isn't one we accept")
  })
})

describe("what the server will read", () => {
  it("doesn't follow redirects", async () => {
    for (const status of [301, 302, 303, 307, 308]) {
      let hits = 0
      const { deps, seen } = await site((_req, res) => { hits++; res.writeHead(status, { location: "http://169.254.169.254/latest/meta-data" }).end() })
      expect((await refusal(fetchDocument(APP, deps))).transient).toBe(false)
      expect([hits, seen.requests]).toEqual([1, 1])
    }
  })

  it("stops reading at 5 KB, whatever the site says the length is", async () => {
    let written = 0
    const { deps } = await site((_req, res) => {
      res.setHeader("content-type", "application/json")
      const more = () => { while (!res.destroyed && written < 50_000_000) { written += 65_536; if (!res.write(" ".repeat(65_536))) return void res.once("drain", more) } }
      more()
    })
    expect((await refusal(fetchDocument(APP, deps))).message).toBe("its description is too long")
    expect(written).toBeLessThan(50_000_000)
    const exact = await site((_req, res) => { res.setHeader("content-type", "application/json"); res.end("x".repeat(MAX_DOCUMENT_BYTES)) })
    expect((await fetchDocument(APP, exact.deps)).text).toHaveLength(MAX_DOCUMENT_BYTES)
  })

  it("gives up at the deadline on a site that says nothing, drips, or whose DNS never answers", async () => {
    const silent = await site(() => {}, undefined, 150)
    const drip = await site((_req, res) => {
      res.setHeader("content-type", "application/json")
      const t = setInterval(() => res.write(" "), 20)
      res.on("close", () => clearInterval(t))
    }, undefined, 150)
    const noDns: FetchDeps = { ...silent.deps, resolve: () => new Promise(() => {}) }
    for (const deps of [silent.deps, drip.deps, noDns]) {
      const started = Date.now()
      expect(await refusal(fetchDocument(APP, deps))).toEqual({ message: "its site took too long to answer", transient: true })
      expect(Date.now() - started).toBeLessThan(1500)
    }
  })

  it("wants a 200 with plain JSON, and calls only the site's own trouble worth retrying", async () => {
    const answer = async (status: number, headers: Record<string, string>) => refusal(fetchDocument(APP, (await site((_req, res) => { res.writeHead(status, headers).end(doc()) })).deps))
    expect((await answer(404, { "content-type": "application/json" })).transient).toBe(false)
    expect((await answer(201, { "content-type": "application/json" })).transient).toBe(false)
    expect((await answer(503, { "content-type": "application/json" })).transient).toBe(true)
    expect((await answer(200, { "content-type": "text/html" })).message).toBe("its description isn't JSON")
    expect((await answer(200, { "content-type": "application/json", "content-encoding": "gzip" })).message).toBe("its description is compressed")
    const typed = await site((_req, res) => { res.setHeader("content-type", "application/oauth-client+json; charset=utf-8"); res.end(doc()) })
    expect((await fetchDocument(APP, typed.deps)).text).toBe(doc())
    expect((await refusal(fetchDocument(APP, { ...typed.deps, resolve: async () => [] }))).transient).toBe(true)
  })

  it("refuses documents that are malformed, someone else's, or need what we don't have", () => {
    for (const text of ["", "{", "null", "[]", "3", '"x"', doc({ client_id: `${APP}?` }), doc({ client_id: undefined }), doc({ client_name: undefined }), doc({ client_name: "\u202e\u0000 " }), doc({ client_name: 3 }),
      doc({ redirect_uris: undefined }), doc({ redirect_uris: "https://assistant.test/back" }), doc({ redirect_uris: [1] }), doc({ redirect_uris: ["http://assistant.test/back", "javascript:alert(1)", "app://back", "https://a@b.test/"] }),
      doc({ client_secret: "x" }), doc({ grant_types: ["client_credentials"] }), doc({ grant_types: "authorization_code" }), doc({ response_types: ["token"] }),
      doc({ token_endpoint_auth_method: "private_key_jwt" }), doc({ token_endpoint_auth_methods_supported: ["private_key_jwt"] }), doc({ token_endpoint_auth_methods_supported: [] })
    ]) expect(() => readDocument(APP, text), text).toThrow(ClientRefused)
    expect(readDocument(APP, doc())).toEqual({ clientId: APP, name: "Helper", redirectUris: ["https://assistant.test/back"], refresh: false })
    expect(readDocument(APP, doc({ grant_types: ["authorization_code", "refresh_token"], token_endpoint_auth_methods_supported: ["none", "private_key_jwt"] })).refresh).toBe(true)
  })

  it("cleans names: one short line with nothing hidden in it", () => {
    expect(cleanName("  Claude\n\t\u202eedualC\u200b\u0007  Pro ")).toBe("Claude edualC Pro")
    expect([...cleanName("🙂".repeat(100))]).toHaveLength(60)
  })
})

describe("where an app may send people back to", () => {
  const registered = ["https://assistant.test/back", "https://assistant.test/q?a=1", "http://127.0.0.1/cb", "http://localhost:3000/cb", "http://[::1]/cb"]
  it("is exactly what it registered; only a port on the writer's own device may differ", () => {
    for (const uri of ["https://assistant.test/back", "https://assistant.test/q?a=1", "http://127.0.0.1/cb", "http://127.0.0.1:51234/cb", "http://localhost:3000/cb", "http://localhost:9/cb", "http://[::1]:8080/cb"]) expect(redirectAllowed(registered, uri), uri).toBe(true)
    for (const uri of [
      "", "https://assistant.test/back/", "https://assistant.test/back?x=1", "https://assistant.test/back#x", "https://assistant.test:8443/back", "https://assistant.test:443/back", "https://ASSISTANT.test/back", "https://assistant.test/Back", "https://assistant.test/%62ack",
      "https://assistant.test.evil.test/back", "https://assistant.test@evil.test/back", "https://evil.test/back", "http://assistant.test/back", "//assistant.test/back", "https://assistant.test/back/../evil", "https://assistant.test\\back",
      "http://127.0.0.1:51234/other", "http://127.0.0.1:51234/cb?x=1", "http://127.0.0.1:99999/cb", "http://127.0.0.1:80@evil.test/cb", "http://127.0.0.1.evil.test/cb", "http://127.0.0.2:80/cb", "https://127.0.0.1:80/cb", "http://localhost.evil.test/cb", "javascript:alert(1)", "https://assistant.test/back\r\nx: y"
    ]) expect(redirectAllowed(registered, uri), uri).toBe(false)
  })
})

describe("remembering apps", () => {
  const directory = (answers: Array<{ text: string; cacheControl?: string } | ClientRefused>) => {
    const state = { fetches: 0 }
    return { state, d: makeClientDirectory(async () => { state.fetches++; const a = answers.shift()!; if (a instanceof Error) throw a; return { text: a.text, cacheControl: a.cacheControl ?? "" } }) }
  }
  it("believes the site's cache header, between a minute and an hour, and not at all for no-store", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    for (const [header, minutes] of [["", 5], ["max-age=1", 1], ["public, max-age=600", 10], ["max-age=99999999", 60], ["no-store", 0]] as const) {
      const { d } = directory([{ text: doc(), cacheControl: header }])
      await d.fetch(APP)
      const start = Date.now()
      expect(d.cached(APP) !== undefined, header).toBe(minutes > 0)
      if (minutes > 0) { vi.setSystemTime(start + minutes * 60_000 - 1); expect(d.cached(APP), header).toBeDefined() }
      vi.setSystemTime(start + minutes * 60_000 + 1)
      expect(d.cached(APP), header).toBeUndefined()
    }
  })
  it("never caches a failure, and keeps a known app through a short outage but not through a bad document", async () => {
    const { d, state } = directory([new ClientRefused("down", true), { text: doc() }, new ClientRefused("down", true), { text: "{" }, new ClientRefused("down", true)])
    await refusal(d.fetch(APP))
    expect(d.cached(APP)).toBeUndefined()
    expect((await d.fetch(APP)).name).toBe("Helper")
    expect((await d.fetch(APP)).name).toBe("Helper")
    await refusal(d.fetch(APP))
    expect(d.cached(APP)).toBeUndefined()
    await refusal(d.fetch(APP))
    expect(state.fetches).toBe(5)
  })
  it("fetches a few at a time and turns away a crowd", async () => {
    let running = 0, most = 0
    const d = makeClientDirectory(async (id) => { most = Math.max(most, ++running); await new Promise((r) => setTimeout(r, 10)); running--; return { text: doc({ client_id: id }), cacheControl: "" } })
    const all = await Promise.allSettled(Array.from({ length: 40 }, (_, i) => d.fetch(`https://assistant.test/${i}`)))
    expect([most, all.filter((r) => r.status === "fulfilled").length]).toEqual([3, 15])
  })
})
