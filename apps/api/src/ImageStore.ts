import { ImageNotFound, MAX_IMAGES_PER_ACCOUNT, QuotaExceeded, type ImageUploadRequest } from "@pocketpress/schema"
import { Context, Effect, Layer, Option } from "effect"

/** What the server knows about one picture. The bytes are in ImageFiles, under `imageId` and `imageId-s`. */
export interface ImageRecord extends ImageUploadRequest {
  readonly imageId: string
  readonly ownerId: string
  /** Both files arrived and were checked. */
  readonly ready: boolean
  readonly createdAt: string
}

export interface ImageStoreShape {
  /**
   * Set aside room for a picture before it's uploaded. Counts against `maxBytes` whether or not the
   * upload ever finishes, so unfinished uploads can't fill storage. Idempotent: a retry returns the
   * record, a stored picture as it is. Someone else's id fails as if it didn't exist.
   */
  readonly reserve: (
    ownerId: string,
    imageId: string,
    meta: ImageUploadRequest,
    maxBytes: number
  ) => Effect.Effect<ImageRecord, ImageNotFound | QuotaExceeded>
  readonly get: (ownerId: string, imageId: string) => Effect.Effect<Option.Option<ImageRecord>>
  readonly markReady: (ownerId: string, imageId: string) => Effect.Effect<void>
  /** Which of these are this owner's and stored. */
  readonly readyAmong: (ownerId: string, imageIds: ReadonlyArray<string>) => Effect.Effect<ReadonlySet<string>>
  readonly list: (ownerId: string) => Effect.Effect<ReadonlyArray<string>>
  readonly remove: (ownerId: string, imageId: string) => Effect.Effect<void>
}

export const imageQuota = (maxBytes: number) =>
  new QuotaExceeded({
    kind: "images", limit: maxBytes,
    message: `You've used all your space for pictures (${Math.round(maxBytes / (1024 * 1024))} MB).`
  })

/** Why there's no room, given what the owner's other pictures take. */
export const imageRoomProblem = (held: { count: number; bytes: number }, meta: ImageUploadRequest, maxBytes: number): QuotaExceeded | undefined =>
  held.count >= MAX_IMAGES_PER_ACCOUNT || held.bytes + meta.bytes + meta.smallBytes > maxBytes ? imageQuota(maxBytes) : undefined

export class ImageStore extends Context.Service<ImageStore, ImageStoreShape>()("pocketpress/ImageStore") {
  static readonly layerMemory = Layer.sync(ImageStore, () => {
    const images = new Map<string, ImageRecord>()
    const own = (ownerId: string, imageId: string) => {
      const found = images.get(imageId)
      return found?.ownerId === ownerId ? found : undefined
    }
    return ImageStore.of({
      reserve: (ownerId, imageId, meta, maxBytes) =>
        Effect.suspend((): Effect.Effect<ImageRecord, ImageNotFound | QuotaExceeded> => {
          const found = images.get(imageId)
          if (found && found.ownerId !== ownerId) return Effect.fail(new ImageNotFound({ imageId }))
          if (found?.ready) return Effect.succeed(found)
          const held = { count: 0, bytes: 0 }
          for (const [id, r] of images) if (r.ownerId === ownerId && id !== imageId) { held.count++; held.bytes += r.bytes + r.smallBytes }
          const problem = imageRoomProblem(held, meta, maxBytes)
          if (problem) return Effect.fail(problem)
          const record: ImageRecord = { ...meta, imageId, ownerId, ready: false, createdAt: found?.createdAt ?? new Date().toISOString() }
          images.set(imageId, record)
          return Effect.succeed(record)
        }),
      get: (ownerId, imageId) => Effect.sync(() => Option.fromNullishOr(own(ownerId, imageId))),
      markReady: (ownerId, imageId) =>
        Effect.sync(() => {
          const found = own(ownerId, imageId)
          if (found) images.set(imageId, { ...found, ready: true })
        }),
      readyAmong: (ownerId, imageIds) => Effect.sync(() => new Set(imageIds.filter((id) => own(ownerId, id)?.ready))),
      list: (ownerId) => Effect.sync(() => [...images.values()].filter((r) => r.ownerId === ownerId).map((r) => r.imageId)),
      remove: (ownerId, imageId) => Effect.sync(() => { if (own(ownerId, imageId)) images.delete(imageId) })
    })
  })
}
