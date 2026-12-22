import { MAX_IMAGE_BYTES } from "@pocketpress/schema"
import { ConfigProvider, Effect, Exit, Layer, Option, Redacted } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { afterEach, describe, expect, it } from "vitest"
import { BlogAddress, BlogRoutes } from "../src/blog.ts"
import { ApiRoutes } from "../src/handlers.ts"
import { ImageFiles, presign, r2Files } from "../src/ImageFiles.ts"
import { IMAGE_FILE_REQUESTS_PER_MINUTE, ImageFileRoutes } from "../src/imageRoutes.ts"
import { ImageStore } from "../src/ImageStore.ts"
import { Mailer } from "../src/Mailer.ts"
import { imageStoreLayer, stores } from "./layers.ts"

/** Pictures: the records on both stores, the real upload routes, and the R2 client against a fake fetch. */
const apps: Array<{ dispose: () => Promise<void> }> = []
afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.dispose()))
})

const makeApp = (env: Record<string, string> = {}) => {
  const config = ConfigProvider.layer(ConfigProvider.fromEnv({ env }))
  const app = HttpRouter.toWebHandler(
    Layer.mergeAll(ApiRoutes, BlogRoutes, ImageFileRoutes).pipe(Layer.provide([
      stores.pipe(Layer.provide(config)), BlogAddress.layer.pipe(Layer.provide(config)), Mailer.layerLog, HttpServer.layerServices, config
    ])),
    { disableLogger: true }
  ) as unknown as { handler: (r: Request) => Promise<Response>; dispose: () => Promise<void> }
  apps.push(app)
  const call = (method: string, path: string, opts: { body?: unknown; cookie?: string; raw?: Uint8Array; type?: string; host?: string } = {}) =>
    app.handler(new Request(path.startsWith("http") ? path : `http://${opts.host ?? "pp.test"}${path}`, {
      method,
      headers: {
        ...(opts.body === undefined ? {} : { "content-type": "application/json" }),
        ...(opts.type ? { "content-type": opts.type } : {}),
        ...(opts.cookie ? { cookie: opts.cookie } : {})
      },
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : opts.raw ? { body: opts.raw as Uint8Array<ArrayBuffer> } : {})
    }))
  const signIn = async (email: string) => {
    const { devLink } = (await (await call("POST", "/api/auth/link", { body: { email } })).json()) as { devLink: string }
    const res = await call("POST", "/api/auth/verify", { body: { token: new URL(devLink).searchParams.get("signin") } })
    return res.headers.get("set-cookie")!.split(";")[0]!
  }
  return { call, signIn }
}
type App = ReturnType<typeof makeApp>

/** A file that starts like a WebP. */
const webp = (size: number) => {
  const bytes = new Uint8Array(size)
  bytes.set(new TextEncoder().encode("RIFF"), 0)
  bytes.set(new TextEncoder().encode("WEBP"), 8)
  return bytes
}
const meta = { type: "image/webp", bytes: 100, smallBytes: 40, width: 1600, height: 1200 }
const ID = "img_abcdefghij0123456789"
const OTHER = "img_zyxwvutsrq9876543210"
interface Upload { state: string; uploads: Array<{ url: string; headers: Record<string, string> }> }

const reserve = (app: App, cookie: string, id = ID, body: unknown = meta) => app.call("POST", `/api/images/${id}/upload`, { cookie, body })
const confirm = (app: App, cookie: string, id = ID) => app.call("POST", `/api/images/${id}/confirm`, { cookie })
const put = (app: App, target: Upload["uploads"][number], file: Uint8Array) => app.call("PUT", target.url, { raw: file, type: target.headers["content-type"]! })
const upload = async (app: App, cookie: string, id = ID) => {
  const { uploads } = (await (await reserve(app, cookie, id)).json()) as Upload
  expect((await put(app, uploads[0]!, webp(100))).status).toBe(200)
  expect((await put(app, uploads[1]!, webp(40))).status).toBe(200)
  expect((await confirm(app, cookie, id)).status).toBe(200)
}

const publishable = async (app: App, cookie: string, imageId = ID) => {
  expect((await app.call("PUT", "/api/blog", { cookie, body: { handle: "amy", title: "Amy", description: "", themeId: "paper" } })).status).toBe(200)
  const block = {
    id: "b1", type: "image", rev: 0, activeId: "v1", attrs: { imageId, width: 1600, height: 1200, alt: "A boat" },
    variants: [{ id: "v1", content: [], source: "human", createdAt: "2026-01-01T00:00:00.000Z" }]
  }
  const res = await app.call("POST", "/api/posts/p1/sync", { cookie, body: { title: "Boats", order: ["b1"], ops: [{ opId: "o1", blockId: "b1", baseRev: 0, block }] } })
  const { post } = (await res.json()) as { post: { version: number } }
  return () => app.call("POST", "/api/posts/p1/publish", { cookie, body: { expectedVersion: post.version, themeId: null } })
}

describe("uploading a picture", () => {
  it("is reserved, sent, confirmed, served safely, and needs no second upload", async () => {
    const app = makeApp()
    const cookie = await app.signIn("amy@example.com")
    expect(((await (await app.call("GET", "/api/status")).json()) as { images: string }).images).toBe("/i")
    await upload(app, cookie)
    const again = (await (await reserve(app, cookie)).json()) as Upload
    expect(again).toEqual({ state: "ready", uploads: [] })
    const got = await app.call("GET", `/i/${ID}-s`)
    expect(got.status).toBe(200)
    expect(got.headers.get("content-type")).toBe("image/webp")
    expect(got.headers.get("x-content-type-options")).toBe("nosniff")
    expect(got.headers.get("content-security-policy")).toBe("default-src 'none'")
    expect(got.headers.get("cache-control")).toBe("public, max-age=31536000, immutable")
  })

  it("is refused when confirmed early, and when what arrived isn't a picture", async () => {
    const app = makeApp()
    const cookie = await app.signIn("amy@example.com")
    const { uploads } = (await (await reserve(app, cookie)).json()) as Upload
    expect((await confirm(app, cookie)).status).toBe(409)
    expect((await put(app, uploads[0]!, new TextEncoder().encode("<svg".padEnd(100, " ")))).status).toBe(200)
    expect((await put(app, uploads[1]!, webp(40))).status).toBe(200)
    expect((await confirm(app, cookie)).status).toBe(422)
    expect((await app.call("GET", `/i/${ID}`)).status).toBe(404)
    expect((await app.call("GET", `/i/${ID}-s`)).status).toBe(404)
  })

  it("answers malformed requests with 4xx", async () => {
    const app = makeApp()
    const cookie = await app.signIn("amy@example.com")
    const bad = [
      { ...meta, type: "image/svg+xml" }, { ...meta, bytes: MAX_IMAGE_BYTES + 1 }, { ...meta, bytes: 0 }, { ...meta, width: 2001 }, { ...meta, height: 1.5 }, {}
    ]
    for (const body of bad) expect((await reserve(app, cookie, ID, body)).status).toBe(400)
    for (const id of ["img_short", "p_abcdefghij0123456789", "img_abcdefghij.123456789"]) expect((await reserve(app, cookie, id)).status).toBe(400)
    expect((await confirm(app, cookie, OTHER)).status).toBe(404)
  })

  it("keeps one writer's picture ids from another", async () => {
    const app = makeApp()
    const amy = await app.signIn("amy@example.com")
    const eve = await app.signIn("eve@example.com")
    await upload(app, amy)
    expect((await reserve(app, eve)).status).toBe(404)
    expect((await confirm(app, eve)).status).toBe(404)
  })
})

describe("abuse", () => {
  it("lets nobody without a session ask for an address, and nobody without a signed address send a file", async () => {
    const app = makeApp()
    expect((await app.call("POST", `/api/images/${ID}/upload`, { body: meta })).status).toBe(401)
    expect((await app.call("POST", `/api/images/${ID}/confirm`)).status).toBe(401)
    const cookie = await app.signIn("amy@example.com")
    const [large, small] = ((await (await reserve(app, cookie)).json()) as Upload).uploads
    const forged = large!.url.replace(/sig=[^&]+/, "sig=nope")
    const renamed = large!.url.replace(ID, OTHER)
    const bigger = large!.url.replace("size=100", "size=200")
    for (const [url, file] of [[forged, webp(100)], [renamed, webp(100)], [bigger, webp(200)], [large!.url, webp(101)], [small!.url, webp(100)]] as const) {
      expect((await app.call("PUT", url, { raw: file, type: "image/webp" })).status).toBe(403)
    }
    expect((await app.call("PUT", large!.url, { raw: webp(100), type: "text/html" })).status).toBe(403)
    expect((await app.call("PUT", large!.url, { raw: webp(MAX_IMAGE_BYTES + 1), type: "image/webp" })).status).toBe(413)
    expect((await app.call("GET", `/i/${ID}`)).status).toBe(404)
  })

  it("slows one address that hammers the file routes", async () => {
    const app = makeApp()
    for (let i = 0; i < IMAGE_FILE_REQUESTS_PER_MINUTE; i++) await app.call("GET", `/i/${ID}`)
    const res = await app.call("GET", `/i/${ID}`)
    expect(res.status).toBe(429)
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0)
  })

  it("gives a new account a quarter of the hourly uploads", async () => {
    const app = makeApp({ IMAGE_UPLOADS_PER_HOUR: "8" })
    const cookie = await app.signIn("amy@example.com")
    const statuses: Array<number> = []
    for (let i = 0; i < 3; i++) statuses.push((await reserve(app, cookie)).status)
    expect(statuses).toEqual([200, 200, 429])
  })

  it("counts unfinished uploads against a new account's 100 MB", async () => {
    const app = makeApp()
    const cookie = await app.signIn("amy@example.com")
    const big = { ...meta, bytes: MAX_IMAGE_BYTES, smallBytes: MAX_IMAGE_BYTES }
    for (let i = 0; i < 10; i++) expect((await reserve(app, cookie, `img_full_picture_no_0${i}`, big)).status).toBe(200)
    const res = await reserve(app, cookie, OTHER, meta)
    expect(res.status).toBe(413)
    expect(await res.json()).toMatchObject({ _tag: "QuotaExceeded", kind: "images", limit: 100 * 1024 * 1024 })
    // Retrying one already counted still works.
    expect((await reserve(app, cookie, "img_full_picture_no_00", big)).status).toBe(200)
  })
})

describe("publishing a post with a picture", () => {
  it("waits for the upload, then puts both sizes on the page with a narrowed CSP", async () => {
    const app = makeApp()
    const cookie = await app.signIn("amy@example.com")
    const publish = await publishable(app, cookie)
    const early = await publish()
    expect(early.status).toBe(422)
    expect(await early.json()).toMatchObject({ reason: "images-uploading", message: "1 image is still uploading." })
    await upload(app, cookie)
    expect((await publish()).status).toBe(200)
    const page = await app.call("GET", "/@amy/boats")
    const html = await page.text()
    expect(html).toContain(`<img src="http://pp.test/i/${ID}" srcset="http://pp.test/i/${ID}-s 1000w, http://pp.test/i/${ID} 1600w" sizes="(max-width: 700px) 100vw, 700px" alt="A boat" width="1600" height="1200" loading="lazy">`)
    expect(page.headers.get("content-security-policy")).toContain("img-src 'self' http://pp.test data:;")
    expect((await app.call("GET", "/@amy")).headers.get("content-security-policy")).toContain("img-src 'self' data:;")
    expect(await (await app.call("GET", "/@amy/feed.xml")).text()).toContain(`http://pp.test/i/${ID}-s 1000w`)
  })

  it("never shows another writer's picture", async () => {
    const app = makeApp()
    const amy = await app.signIn("amy@example.com")
    const eve = await app.signIn("eve@example.com")
    await upload(app, eve, OTHER)
    expect((await (await publishable(app, amy, OTHER))()).status).toBe(422)
  })

  it("deletes the files with the account", async () => {
    const app = makeApp()
    const cookie = await app.signIn("amy@example.com")
    await upload(app, cookie)
    expect((await app.call("POST", "/api/account/delete", { cookie, body: { confirm: "amy@example.com" } })).status).toBe(204)
    expect((await app.call("GET", `/i/${ID}`)).status).toBe(404)
    expect((await app.call("GET", `/i/${ID}-s`)).status).toBe(404)
  })
})

describe("picture records", () => {
  const run = <A, E>(f: (s: typeof ImageStore.Service) => Effect.Effect<A, E>) =>
    Effect.runPromise(Effect.flatMap(Effect.gen(function* () { return yield* ImageStore }), f).pipe(Effect.provide(imageStoreLayer)))
  const upload = { type: "image/webp" as const, bytes: 60, smallBytes: 20, width: 10, height: 10 }

  it("reserve, finish, list and remove, one owner at a time", async () => {
    await run((s) =>
      Effect.gen(function* () {
        expect((yield* s.reserve("u1", ID, upload, 1000)).ready).toBe(false)
        expect([...(yield* s.readyAmong("u1", [ID]))]).toEqual([])
        yield* s.markReady("u2", ID)
        expect(Option.getOrThrow(yield* s.get("u1", ID)).ready).toBe(false)
        yield* s.markReady("u1", ID)
        expect([...(yield* s.readyAmong("u1", [ID, OTHER]))]).toEqual([ID])
        expect([...(yield* s.readyAmong("u2", [ID]))]).toEqual([])
        expect((yield* s.reserve("u1", ID, { ...upload, bytes: 999 }, 1000)).bytes).toBe(60)
        expect(Option.isNone(yield* s.get("u2", ID))).toBe(true)
        yield* s.remove("u2", ID)
        expect(yield* s.list("u1")).toEqual([ID])
        yield* s.remove("u1", ID)
        expect(yield* s.list("u1")).toEqual([])
      }))
  })

  it("keeps to the owner's room, counting both sizes", async () => {
    await run((s) =>
      Effect.gen(function* () {
        yield* s.reserve("u1", ID, upload, 160)
        yield* s.reserve("u1", OTHER, upload, 160)
        expect(Exit.isFailure(yield* Effect.exit(s.reserve("u1", "img_third_picture_00000", upload, 160)))).toBe(true)
        expect(Exit.isFailure(yield* Effect.exit(s.reserve("u2", ID, upload, 160)))).toBe(true)
        yield* s.reserve("u2", "img_third_picture_00000", upload, 160)
      }))
  })
})

describe("R2", () => {
  it("signs addresses the way AWS documents it", () => {
    const url = presign({
      method: "GET", url: "https://examplebucket.s3.amazonaws.com/test.txt", accessKey: "AKIAIOSFODNN7EXAMPLE",
      secret: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", region: "us-east-1", expiresSeconds: 86400, now: new Date("2013-05-24T00:00:00Z")
    })
    expect(new URL(url).searchParams.get("X-Amz-Signature")).toBe("aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404")
  })

  const settings = { account: "acct", accessKey: "key", secret: Redacted.make("secret"), bucket: "pics", publicUrl: "https://img.example.com" }

  it("signs the length and type of an upload, reads a file's size and start, and deletes", async () => {
    const seen: Array<string> = []
    const files = r2Files(settings, (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      seen.push(`${init?.method} ${url.host}${url.pathname}`)
      if (url.pathname.endsWith("gone")) return new Response(null, { status: 404 })
      if (init?.method === "DELETE") return new Response(null, { status: 204 })
      return new Response(webp(16), { status: 206, headers: { "content-range": "bytes 0-15/100" } })
    }) as typeof fetch)
    const target = files.upload(ID, "image/webp", 100)
    expect(new URL(target.url).searchParams.get("X-Amz-SignedHeaders")).toBe("content-length;content-type;host")
    expect(target.headers).toEqual({ "content-type": "image/webp" })
    const found = Option.getOrThrow(await Effect.runPromise(files.inspect(ID)))
    expect(found.size).toBe(100)
    expect(Option.isNone(await Effect.runPromise(files.inspect("gone")))).toBe(true)
    await Effect.runPromise(files.remove(ID))
    expect(seen).toEqual([`GET acct.r2.cloudflarestorage.com/pics/${ID}`, "GET acct.r2.cloudflarestorage.com/pics/gone", `DELETE acct.r2.cloudflarestorage.com/pics/${ID}`])
  })

  it("asks to be tried again when R2 is down", async () => {
    const files = r2Files(settings, (async () => new Response("no", { status: 500 })) as typeof fetch)
    expect(Exit.isFailure(await Effect.runPromiseExit(files.inspect(ID)))).toBe(true)
  })

  const fromEnv = (env: Record<string, string>) =>
    Effect.runPromiseExit(Effect.gen(function* () { return yield* ImageFiles }).pipe(
      Effect.provide(ImageFiles.layerFromEnv.pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env })))))
    ))
  const r2 = { R2_ACCOUNT_ID: "a", R2_ACCESS_KEY_ID: "k", R2_SECRET_ACCESS_KEY: "s", R2_BUCKET: "b", IMAGES_URL: "https://img.example.com/", DATABASE_URL: "postgres://x" }

  it("is used only with all its settings and a database; otherwise memory without a database, off with one", async () => {
    const ok = async (env: Record<string, string>) => {
      const exit = await fromEnv(env)
      if (!Exit.isSuccess(exit)) throw new Error("refused")
      return { enabled: exit.value.enabled, base: exit.value.publicBase }
    }
    expect(await ok({})).toEqual({ enabled: true, base: undefined })
    expect(await ok({ DATABASE_URL: "postgres://x" })).toEqual({ enabled: false, base: undefined })
    expect(await ok(r2)).toEqual({ enabled: true, base: "https://img.example.com" })
    for (const env of [{ ...r2, R2_BUCKET: "" }, { ...r2, DATABASE_URL: undefined as unknown as string }, { ...r2, IMAGES_URL: "http://img.example.com" }]) {
      const clean = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined))
      expect(Exit.isFailure(await fromEnv(clean))).toBe(true)
    }
  })
})
