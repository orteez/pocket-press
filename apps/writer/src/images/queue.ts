import type { ImageUpload, ImageUploadRequest, UploadTarget } from "@pocketpress/schema"
import { backoffDelay, classify } from "../local/resilience.ts"
import type { ImageRecord, ImageRecords } from "./store.ts"

/** The parts of the API an upload needs; tests pass a fake. */
export interface ImageApi {
  imageUpload(imageId: string, payload: ImageUploadRequest): Promise<ImageUpload>
  imageConfirm(imageId: string): Promise<ImageUpload>
}

/** How long a picture the server refused is left before it's offered again (space may have been made). */
const PARK_MS = 30 * 60_000
/** A 5 MB picture on a poor connection still arrives in this. */
const PUT_TIMEOUT_MS = 5 * 60_000

const put = async (target: UploadTarget, body: ArrayBuffer, type: string): Promise<void> => {
  const res = await fetch(target.url, { method: "PUT", headers: target.headers, body: new Blob([body], { type }), signal: AbortSignal.timeout(PUT_TIMEOUT_MS) })
  // Whatever storage says, a later try with a fresh address may work.
  if (!res.ok) throw new Error(`upload failed (${res.status})`)
}

/**
 * The upload queue: its own, beside the sync engine, so text never waits for a picture. One at a
 * time, retried with the same back-off as syncs. Every step can be repeated, so an app killed part
 * way simply starts that picture again.
 */
export class Uploader {
  private running: Promise<void> | null = null
  private again = false
  private failures = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private disposed = false
  private readonly listeners = new Set<() => void>()

  constructor(private readonly records: ImageRecords, private readonly api: ImageApi, private readonly send = put) {}

  /** Called whenever a picture finishes uploading or is refused. */
  subscribe(f: () => void): () => void {
    this.listeners.add(f)
    return () => this.listeners.delete(f)
  }

  dispose() {
    this.disposed = true
    clearTimeout(this.timer)
    this.listeners.clear()
  }

  /** Upload what's waiting, now. Never rejects. */
  kick(): Promise<void> {
    if (this.disposed) return Promise.resolve()
    if (this.running) {
      this.again = true
      return this.running
    }
    clearTimeout(this.timer)
    this.running = (async () => {
      try {
        do {
          this.again = false
          for (const record of await this.records.all()) {
            if (this.disposed) return
            if (record.uploaded || (record.problemAt !== undefined && Date.now() - record.problemAt < PARK_MS)) continue
            await this.upload(record)
          }
        } while (this.again && !this.disposed)
        this.failures = 0
      } catch (error) {
        const failure = classify(error)
        const wait = Math.max(backoffDelay(++this.failures), failure.kind === "retry" ? failure.afterMs ?? 0 : 0)
        if (!this.disposed) this.timer = setTimeout(() => void this.kick(), wait)
      } finally {
        this.running = null
      }
    })()
    return this.running
  }

  /** Throws when it's worth trying again later; a refusal is noted on the record. */
  private async upload(record: ImageRecord) {
    const { imageId, type, width, height, large, small } = record
    // Without the large copy there's nothing to send; this can't happen to a record we wrote.
    if (!large) return
    try {
      const upload = await this.api.imageUpload(imageId, { type, width, height, bytes: large.byteLength, smallBytes: small.byteLength })
      if (upload.state === "pending") {
        await this.send(upload.uploads[0]!, large, type)
        await this.send(upload.uploads[1]!, small, type)
        await this.api.imageConfirm(imageId)
      }
    } catch (error) {
      const failure = classify(error)
      if (failure.kind !== "refused" && failure.kind !== "garbage") throw error
      const problem = error instanceof Error && error.message ? error.message : "The server wouldn't take this picture."
      await this.records.put({ ...record, problem, problemAt: Date.now() })
      this.emit()
      return
    }
    const { large: _, problem: __, problemAt: ___, ...kept } = record
    await this.records.put({ ...kept, uploaded: true })
    this.emit()
  }

  private emit() {
    for (const f of this.listeners) f()
  }
}
