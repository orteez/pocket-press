import "fake-indexeddb/auto"
import type { ImageUpload } from "@pocketpress/schema"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Uploader, type ImageApi } from "../src/images/queue.ts"
import { fit } from "../src/images/resize.ts"
import { ImageRecords, type ImageRecord } from "../src/images/store.ts"

const pending: ImageUpload = { state: "pending", uploads: [{ url: "/large", headers: {} }, { url: "/small", headers: {} }] }
const record = (imageId: string): ImageRecord => ({ imageId, type: "image/webp", width: 10, height: 10, large: new ArrayBuffer(8), small: new ArrayBuffer(4), uploaded: false })
const api = (over: Partial<ImageApi> = {}): ImageApi => ({ imageUpload: async () => pending, imageConfirm: async () => ({ state: "ready", uploads: [] }), ...over })

let n = 0
let records: ImageRecords
beforeEach(async () => {
  records = await ImageRecords.open(`test-${n++}`)
})
afterEach(() => {
  records.close()
  vi.useRealTimers()
})

describe("the upload queue", () => {
  it("sends both sizes, then keeps only the small copy", async () => {
    await records.put(record("a"))
    const sent: Array<string> = []
    await new Uploader(records, api(), async (t, body) => void sent.push(`${t.url} ${body.byteLength}`)).kick()
    expect(sent).toEqual(["/large 8", "/small 4"])
    const after = (await records.get("a"))!
    expect(after.uploaded).toBe(true)
    expect(after.large).toBeUndefined()
    expect(after.small.byteLength).toBe(4)
  })

  it("keeps a picture that didn't arrive and sends it again, as after the app is killed", async () => {
    await records.put(record("a"))
    const broken = new Uploader(records, api(), async () => { throw new TypeError("Failed to fetch") })
    await broken.kick()
    broken.dispose()
    expect((await records.get("a"))!.uploaded).toBe(false)
    expect((await records.get("a"))!.large!.byteLength).toBe(8)
    await new Uploader(records, api(), async () => {}).kick()
    expect((await records.get("a"))!.uploaded).toBe(true)
  })

  it("retries by itself after a failure", async () => {
    await records.put(record("a"))
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    let tries = 0
    const uploader = new Uploader(records, api({ imageConfirm: async () => { if (tries++ === 0) throw new Error("not yet"); return { state: "ready", uploads: [] } } }), async () => {})
    await uploader.kick()
    await vi.advanceTimersByTimeAsync(3000)
    vi.useRealTimers()
    await vi.waitFor(async () => expect((await records.get("a"))!.uploaded).toBe(true))
  })

  it("notes a refusal in the server's words and carries on with the others", async () => {
    await records.put(record("a"))
    await records.put(record("b"))
    const full = Object.assign(new Error("You've used all your space for pictures."), { refused: true, _tag: "QuotaExceeded" })
    await new Uploader(records, api({ imageUpload: async (id) => { if (id === "a") throw full; return pending } }), async () => {}).kick()
    expect((await records.get("a"))!.problem).toBe("You've used all your space for pictures.")
    expect((await records.get("a"))!.large!.byteLength).toBe(8)
    expect((await records.get("b"))!.uploaded).toBe(true)
  })

  it("sends nothing when the server already has it", async () => {
    await records.put(record("a"))
    let sent = 0
    await new Uploader(records, api({ imageUpload: async () => ({ state: "ready", uploads: [] }) }), async () => void sent++).kick()
    expect(sent).toBe(0)
    expect((await records.get("a"))!.uploaded).toBe(true)
  })
})

describe("resizing", () => {
  it("shrinks the long side and never enlarges", () => {
    expect(fit(4000, 3000, 2000)).toEqual({ width: 2000, height: 1500 })
    expect(fit(3000, 4000, 1000)).toEqual({ width: 750, height: 1000 })
    expect(fit(640, 480, 2000)).toEqual({ width: 640, height: 480 })
    expect(fit(9000, 1, 1000)).toEqual({ width: 1000, height: 1 })
  })
})
