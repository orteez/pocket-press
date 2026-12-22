import type { UploadTarget } from "@pocketpress/schema"
import { Config, Context, Effect, Layer, Option, Redacted } from "effect"
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { Overloaded } from "./overload.ts"

/**
 * Where picture bytes live (docs/adr/0004): Cloudflare R2, or this process's memory for test mode
 * and tests. The phone uploads straight to the address this hands out, so with R2 the bytes never
 * pass through this server.
 */

/** An upload address works this long. It takes one type and one length. */
export const UPLOAD_SECONDS = 600
/** Memory the in-memory files may take together: it's for trying the app, not keeping pictures. */
export const MAX_MEMORY_FILE_BYTES = 256 * 1024 * 1024
export const MEMORY_UPLOAD_PATH = "/api/image-files/"

export interface StoredFile {
  readonly size: number
  /** The first bytes, to tell what the file really is. */
  readonly head: Uint8Array
}

export interface ImageFilesShape {
  readonly enabled: boolean
  /** Where readers fetch files. Undefined: from this server, at /i. */
  readonly publicBase: string | undefined
  readonly upload: (key: string, type: string, size: number) => UploadTarget
  readonly inspect: (key: string) => Effect.Effect<Option.Option<StoredFile>>
  readonly remove: (key: string) => Effect.Effect<void>
  /** Only the in-memory store: this server takes the upload and serves the file. */
  readonly memory?: {
    /** False when the address wasn't signed by us, has expired, or the file isn't what it was signed for. */
    readonly put: (key: string, query: URLSearchParams, type: string, body: Uint8Array) => "stored" | "refused" | "full"
    readonly get: (key: string) => { readonly type: string; readonly body: Uint8Array } | undefined
  }
}

export class ImageFiles extends Context.Service<ImageFiles, ImageFilesShape>()("pocketpress/ImageFiles") {
  static readonly off = ImageFiles.of({
    enabled: false,
    publicBase: undefined,
    upload: () => ({ url: "", headers: {} }),
    inspect: () => Effect.succeedNone,
    remove: () => Effect.void
  })

  static readonly layerMemory = Layer.sync(ImageFiles, () => {
    const files = new Map<string, { type: string; body: Uint8Array }>()
    let held = 0
    const secret = randomBytes(32)
    const sign = (key: string, type: string, size: number, until: number) =>
      createHmac("sha256", secret).update(`${key}\n${type}\n${size}\n${until}`).digest("base64url")
    return ImageFiles.of({
      enabled: true,
      publicBase: undefined,
      upload: (key, type, size) => {
        const until = Date.now() + UPLOAD_SECONDS * 1000
        const query = new URLSearchParams({ type, size: String(size), until: String(until), sig: sign(key, type, size, until) })
        return { url: `${MEMORY_UPLOAD_PATH}${key}?${query}`, headers: { "content-type": type } }
      },
      inspect: (key) =>
        Effect.sync(() => {
          const f = files.get(key)
          return f ? Option.some({ size: f.body.length, head: f.body.subarray(0, 16) }) : Option.none()
        }),
      remove: (key) =>
        Effect.sync(() => {
          held -= files.get(key)?.body.length ?? 0
          files.delete(key)
        }),
      memory: {
        put: (key, query, type, body) => {
          const signedType = query.get("type") ?? ""
          const size = Number(query.get("size"))
          const until = Number(query.get("until"))
          const given = Buffer.from(query.get("sig") ?? "")
          const wanted = Buffer.from(sign(key, signedType, size, until))
          if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return "refused"
          if (!(until > Date.now()) || type !== signedType || body.length !== size) return "refused"
          const next = held - (files.get(key)?.body.length ?? 0) + body.length
          if (next > MAX_MEMORY_FILE_BYTES) return "full"
          held = next
          files.set(key, { type, body: body.slice() })
          return "stored"
        },
        get: (key) => files.get(key)
      }
    })
  })

  /**
   * R2 when its settings are all there; otherwise memory without a database, and off with one (files
   * that vanish on restart would leave published posts with holes).
   */
  static readonly layerFromEnv = Layer.unwrap(
    Effect.gen(function* () {
      const read = (name: string) => Config.String(name).pipe(Config.withDefault(""))
      const account = (yield* read("R2_ACCOUNT_ID")).trim()
      const accessKey = (yield* read("R2_ACCESS_KEY_ID")).trim()
      const secret = (yield* read("R2_SECRET_ACCESS_KEY")).trim()
      const bucket = (yield* read("R2_BUCKET")).trim()
      const publicUrl = (yield* read("IMAGES_URL")).trim().replace(/\/+$/, "")
      const database = Option.isSome(yield* Config.option(Config.String("DATABASE_URL")))
      const settings = [account, accessKey, secret, bucket, publicUrl]
      if (settings.every((s) => s === "")) {
        if (!database) return ImageFiles.layerMemory
        yield* Effect.logInfo("No R2 settings: pictures are off.")
        return Layer.succeed(ImageFiles, ImageFiles.off)
      }
      if (settings.some((s) => s === "")) {
        return yield* Effect.die(new Error("Pictures need all of R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET and IMAGES_URL (or none of them)."))
      }
      // Without a database the records of who owns which file are lost on restart, while the files stay.
      if (!database) return yield* Effect.die(new Error("R2 needs DATABASE_URL too."))
      if (URL.parse(publicUrl)?.protocol !== "https:") return yield* Effect.die(new Error("IMAGES_URL must be an https address."))
      return Layer.succeed(ImageFiles, r2Files({ account, accessKey, secret: Redacted.make(secret), bucket, publicUrl }))
    })
  )
}

/** RFC 3986 encoding, as AWS signatures want it. */
const encode = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)

/**
 * An AWS Signature V4 presigned URL (R2 speaks S3's). `headers` are signed, so the request must
 * send exactly them; the body isn't.
 */
export const presign = (o: {
  method: string
  url: string
  accessKey: string
  secret: string
  region: string
  expiresSeconds: number
  headers?: Readonly<Record<string, string>>
  now?: Date
}): string => {
  const url = new URL(o.url)
  const date = (o.now ?? new Date()).toISOString().replace(/[-:]|\.\d{3}/g, "")
  const scope = `${date.slice(0, 8)}/${o.region}/s3/aws4_request`
  const headers = Object.entries({ ...o.headers, host: url.host })
    .map(([k, v]) => [k.toLowerCase(), v.trim()] as const)
    .sort(([a], [b]) => (a < b ? -1 : 1))
  const signed = headers.map(([k]) => k).join(";")
  const query = Object.entries({
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${o.accessKey}/${scope}`,
    "X-Amz-Date": date,
    "X-Amz-Expires": String(o.expiresSeconds),
    "X-Amz-SignedHeaders": signed
  }).map(([k, v]) => `${encode(k)}=${encode(v)}`).sort().join("&")
  const canonical = [o.method, url.pathname, query, ...headers.map(([k, v]) => `${k}:${v}`), "", signed, "UNSIGNED-PAYLOAD"].join("\n")
  const toSign = ["AWS4-HMAC-SHA256", date, scope, createHash("sha256").update(canonical).digest("hex")].join("\n")
  const hmac = (key: string | Buffer, data: string) => createHmac("sha256", key).update(data).digest()
  const key = [date.slice(0, 8), o.region, "s3", "aws4_request"].reduce<string | Buffer>(hmac, `AWS4${o.secret}`)
  return `${url.origin}${url.pathname}?${query}&X-Amz-Signature=${hmac(key, toSign).toString("hex")}`
}

export interface R2Settings {
  readonly account: string
  readonly accessKey: string
  readonly secret: Redacted.Redacted
  readonly bucket: string
  readonly publicUrl: string
}

/** How long the server waits on R2 when checking or deleting a file. */
const R2_TIMEOUT_MS = 10_000

/** Files in an R2 bucket. `fetcher` is for tests, which never talk to the real thing. */
export const r2Files = (s: R2Settings, fetcher: typeof fetch = fetch): ImageFilesShape => {
  const signed = (method: string, key: string, headers?: Record<string, string>) =>
    presign({
      method,
      url: `https://${s.account}.r2.cloudflarestorage.com/${s.bucket}/${key}`,
      accessKey: s.accessKey, secret: Redacted.value(s.secret), region: "auto", expiresSeconds: UPLOAD_SECONDS,
      ...(headers ? { headers } : {})
    })
  /** A call to R2; anything but `ok` statuses means "try again later", and nothing about the request is logged. */
  const call = (method: string, key: string, ok: ReadonlyArray<number>, headers: Record<string, string> = {}) =>
    Effect.tryPromise(async () => {
      const res = await fetcher(signed(method, key), { method, headers, signal: AbortSignal.timeout(R2_TIMEOUT_MS) })
      if (!ok.includes(res.status)) throw new Error(`R2 ${method} answered ${res.status}`)
      return { status: res.status, headers: res.headers, body: new Uint8Array(await res.arrayBuffer()) }
    }).pipe(
      Effect.tapError((e) => Effect.logWarning("image storage", String(e.cause))),
      Effect.orElseSucceed(() => undefined),
      Effect.flatMap((r) => (r ? Effect.succeed(r) : Effect.die(new Overloaded("Picture storage didn't answer", 10))))
    )
  return ImageFiles.of({
    enabled: true,
    publicBase: s.publicUrl,
    upload: (key, type, size) => ({
      // Length and type are signed: R2 takes this file and nothing bigger. The browser sends the length itself.
      url: signed("PUT", key, { "content-type": type, "content-length": String(size) }),
      headers: { "content-type": type }
    }),
    inspect: (key) =>
      // The first 16 bytes; the whole size comes with them in Content-Range.
      call("GET", key, [200, 206, 404, 416], { range: "bytes=0-15" }).pipe(
        Effect.map((r) => {
          if (r.status === 404) return Option.none()
          const total = /\/(\d+)$/.exec(r.headers.get("content-range") ?? "")?.[1]
          const size = r.status === 416 ? 0 : total !== undefined ? Number(total) : r.body.length
          return Option.some({ size, head: r.body.subarray(0, 16) })
        })
      ),
    remove: (key) => Effect.asVoid(call("DELETE", key, [200, 204, 404]))
  })
}
