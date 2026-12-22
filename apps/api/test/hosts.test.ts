import { ConfigProvider, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { afterEach, describe, expect, it } from "vitest"
import { BlogAddress, BlogRoutes } from "../src/blog.ts"
import { ApiRoutes } from "../src/handlers.ts"
import { HealthRoutes } from "../src/health.ts"
import { hostName, isInternalHost, requestHost } from "../src/hosts.ts"
import { LegalRoutes } from "../src/legal.ts"
import { Mailer } from "../src/Mailer.ts"
import { stores } from "./layers.ts"

/** Which hosts get the app, which get a blog, and which get nothing. */
const apps: Array<{ dispose: () => Promise<void> }> = []
afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.dispose()))
})

const makeApp = (env: Record<string, string>) => {
  const config = ConfigProvider.layer(ConfigProvider.fromEnv({ env }))
  const app = HttpRouter.toWebHandler(
    Layer.mergeAll(HealthRoutes, ApiRoutes, BlogRoutes, LegalRoutes).pipe(Layer.provide([
      stores.pipe(Layer.provide(config)), BlogAddress.layer.pipe(Layer.provide(config)), Mailer.layerLog, HttpServer.layerServices, config
    ])),
    { disableLogger: true }
  ) as unknown as { handler: (r: Request) => Promise<Response>; dispose: () => Promise<void> }
  apps.push(app)
  return (host: string, path = "/api/status", opts: { method?: string; body?: unknown; cookie?: string; headers?: Record<string, string> } = {}) =>
    app.handler(new Request(`http://socket.test${path}`, {
      method: opts.method ?? "GET",
      headers: { host, ...(opts.body === undefined ? {} : { "content-type": "application/json" }), ...(opts.cookie ? { cookie: opts.cookie } : {}), ...opts.headers },
      ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) })
    }))
}
type Call = ReturnType<typeof makeApp>

const NOTHING = "Nothing is served at this address."
const isApp = async (res: Response) => {
  expect(res.status).toBe(200)
  expect(await res.json()).toMatchObject({ storage: expect.any(String), signUps: expect.any(String) })
}
const isNothing = async (res: Response) => {
  expect(res.status).toBe(404)
  expect(await res.text()).toBe(NOTHING)
  expect(res.headers.get("content-type")).toMatch(/^text\/plain/)
  expect(res.headers.get("cache-control")).toBe("no-store")
}
const makeBlog = async (call: Call, host: string) => {
  const { devLink } = (await (await call(host, "/api/auth/link", { method: "POST", body: { email: "amy@example.com" } })).json()) as { devLink: string }
  const verified = await call(host, "/api/auth/verify", { method: "POST", body: { token: new URL(devLink).searchParams.get("signin") } })
  const cookie = verified.headers.get("set-cookie")!.split(";")[0]!
  const body = { handle: "amy", title: "Slow Notes", description: "", themeId: "paper" }
  expect((await call(host, "/api/blog", { method: "PUT", cookie, body })).status).toBe(200)
}

const BOTH = { PUBLIC_URL: "https://write.example.com", BLOG_DOMAIN: "blogs.test" }

describe("a server that knows its own address", () => {
  it("gives a stranger's domain a plain 404 for every page, method and API call", async () => {
    const call = makeApp(BOTH)
    for (const path of ["/", "/api/status", "/api/nope", "/@amy", "/terms", "/robots.txt"]) await isNothing(await call("amy.com", path))
    await isNothing(await call("amy.com", "/api/auth/link", { method: "POST", body: { email: "a@b.co" } }))
    await isNothing(await call("amy.com", "/api/auth/link", { method: "POST", body: { email: "a@b.co" }, headers: { origin: "http://amy.com" } }))
    await isNothing(await call("amy.com", "/api/status", { method: "OPTIONS" }))
    expect((await call("amy.com", "/", { method: "HEAD" })).status).toBe(404)
  })

  it("isn't fooled by a name that only looks like its own", async () => {
    const call = makeApp(BOTH)
    for (const host of [
      "write.example.com.evil.com", "evilwrite.example.com", "example.com", "www.write.example.com", "evilblogs.test", "8.8.8.8", "[2606:4700::1111]:80",
      "localhost.evil.com", "10.0.0.1.evil.com", "999.1.1.1", "amy.com/write.example.com", "amy.com@", "write.example.com:99999"
    ]) await isNothing(await call(host))
  })

  it("answers at its own address with any port, letter case or trailing dot", async () => {
    const call = makeApp(BOTH)
    for (const host of ["write.example.com", "write.example.com:443", "write.example.com:8080", "WRITE.Example.COM", "write.example.com.", "Write.example.com.:8080"]) {
      await isApp(await call(host))
    }
  })

  it("answers on addresses only its own network can use: localhost, a LAN address, a container's name", async () => {
    const call = makeApp(BOTH)
    for (const host of [
      "localhost:8787", "LOCALHOST", "app.localhost", "127.0.0.1:8080", "0.0.0.0:8080", "192.168.1.20:5173", "10.0.0.5", "172.17.0.2:8080", "100.64.1.2",
      "[::1]:8787", "[::1]", "::1", "[0:0:0:0:0:0:0:1]:8787", "[fd12::3]:8080", "[fe80::1]", "[::ffff:192.168.1.20]:8787",
      "pocketpress:8080", "my_app", "mybox.local:5173", "api.railway.internal:8080"
    ]) await isApp(await call(host))
  })

  it("answers the health check on any host, since a prober uses its own name", async () => {
    const call = makeApp(BOTH)
    for (const host of ["healthcheck.host.example", "8.8.8.8", "127.0.0.1:8080", "write.example.com"]) {
      const res = await call(host, "/healthz")
      expect(res.status, host).toBe(200)
      expect(await res.json(), host).toMatchObject({ ok: true })
    }
    await isNothing(await call("amy.com", "/healthz/more"))
  })

  it("serves blogs on their subdomains with any port, letter case or trailing dot, and nothing on other names there", async () => {
    const call = makeApp(BOTH)
    await makeBlog(call, "write.example.com")
    for (const host of ["amy.blogs.test", "amy.blogs.test:8080", "AMY.Blogs.Test", "amy.blogs.test."]) {
      const res = await call(host, "/")
      expect(res.status, host).toBe(200)
      expect(await res.text(), host).toContain("Slow Notes")
    }
    const nobody = await call("zed.blogs.test", "/")
    expect(nobody.status).toBe(404)
    expect(await nobody.text()).toBe("No blog here.")
    for (const host of ["blogs.test", "www.blogs.test", "a.amy.blogs.test"]) await isNothing(await call(host))
  })

  it("without BLOG_DOMAIN still turns strangers away, and serves blogs at its own address", async () => {
    const call = makeApp({ PUBLIC_URL: "https://write.example.com" })
    await makeBlog(call, "write.example.com")
    expect((await call("write.example.com", "/@amy")).status).toBe(200)
    await isNothing(await call("amy.com", "/@amy"))
  })

  it("keeps the app at its own address when that is under the blog domain on another port", async () => {
    const call = makeApp({ PUBLIC_URL: "http://writer.lvh.me:5173", BLOG_DOMAIN: "http://lvh.me:8787" })
    await isApp(await call("writer.lvh.me:5173"))
    await isApp(await call("writer.lvh.me"))
    await isNothing(await call("lvh.me:8787"))
  })

  it("reads PUBLIC_URL without a scheme, with a port, or as an IPv6 address", async () => {
    await isApp(await makeApp({ PUBLIC_URL: "write.example.com" })("write.example.com"))
    await isApp(await makeApp({ PUBLIC_URL: "http://write.example.com:8080/" })("write.example.com"))
    const call = makeApp({ PUBLIC_URL: "http://[2001:DB8:0::1]:8080" })
    await isApp(await call("[2001:db8::1]:8080"))
    await isNothing(await call("[2001:db8::2]:8080"))
  })
})

describe("behind a proxy", () => {
  it("goes by the forwarded host when there is one, as blogs already did", async () => {
    const call = makeApp(BOTH)
    // A proxy that rewrites Host to its upstream's public name.
    await isApp(await call("app.up.host.example", "/api/status", { headers: { "x-forwarded-host": "write.example.com" } }))
    await isNothing(await call("write.example.com", "/api/status", { headers: { "x-forwarded-host": "amy.com" } }))
    await isNothing(await call("pocketpress:8080", "/api/status", { headers: { "x-forwarded-host": "amy.com, write.example.com" } }))
    // An empty one says nothing, so it doesn't open the door.
    await isNothing(await call("amy.com", "/api/status", { headers: { "x-forwarded-host": "" } }))
  })
})

describe("a server that can't know its own address", () => {
  it("answers on every host when neither PUBLIC_URL nor BLOG_DOMAIN is set, or PUBLIC_URL is empty or unreadable", async () => {
    for (const env of [{}, { PUBLIC_URL: "" }, { PUBLIC_URL: "https://not a host" }]) {
      const call = makeApp(env as Record<string, string>)
      for (const host of ["anything.example.com", "192.168.1.20:8787", "localhost"]) await isApp(await call(host))
    }
  })

  it("with only BLOG_DOMAIN, serves blogs on theirs and the app on every other host", async () => {
    const call = makeApp({ BLOG_DOMAIN: "blogs.test" })
    await makeBlog(call, "anything.example.com")
    expect(await (await call("amy.blogs.test", "/")).text()).toContain("Slow Notes")
    await isApp(await call("anything.example.com"))
    await isApp(await call("app.blogs.test"))
  })
})

describe("reading a host", () => {
  it("spells a name one way", () => {
    expect(["A.com:80", " a.com. ", "a.com, b.com", "[::0001]:80", "::1", "", undefined].map(hostName)).toEqual(["a.com", "a.com", "a.com", "[::1]", "[::1]", undefined, undefined])
  })
  it("a request that names no host is nobody's domain", () => {
    expect(requestHost({ headers: {} as never, originalUrl: "/healthz" })).toBeUndefined()
  })
  it("knows public addresses from private ones at the edges of each range", () => {
    expect(["172.16.0.1", "172.31.255.255", "100.127.255.255", "[fdff::1]", "[::]"].filter(isInternalHost)).toHaveLength(5)
    expect(["172.15.255.255", "172.32.0.1", "100.128.0.1", "192.169.0.1", "[::2]", "[2001:db8::1]", "[::ffff:808:808]", "[nonsense]"].filter(isInternalHost)).toEqual([])
  })
})
