import {
  CurrentUser, ImageNotFound, ImageNotUploaded, ImageRefused, ImagesOff, MAX_IMAGE_STORAGE_BYTES, NEW_ACCOUNT_IMAGE_STORAGE_BYTES, PocketPressApi, SlowDown,
  type ImageUpload
} from "@pocketpress/schema"
import { Config, Effect, Option } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { ImageFiles } from "./ImageFiles.ts"
import { ImageStore } from "./ImageStore.ts"
import { makeLimiter } from "./rateLimit.ts"
import { SignUps } from "./signups.ts"
import { isNewAccount } from "./spam.ts"

/** What a file really is, from its first bytes. Only the two kinds the app makes. */
export const sniffImage = (head: Uint8Array): "image/jpeg" | "image/webp" | undefined => {
  const at = (offset: number, text: string) => [...text].every((c, i) => head[offset + i] === c.charCodeAt(0))
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg"
  return at(0, "RIFF") && at(8, "WEBP") ? "image/webp" : undefined
}

const ready: ImageUpload = { state: "ready", uploads: [] }
const off = new ImagesOff({ message: "This server doesn't keep pictures." })
const smallKey = (imageId: string) => `${imageId}-s`

/** Delete every picture this account has, files first, so a failure part way can be tried again. */
export const purgeImages = (ownerId: string) =>
  Effect.gen(function* () {
    const store = yield* ImageStore
    const files = yield* ImageFiles
    yield* Effect.forEach(yield* store.list(ownerId), (imageId) =>
      Effect.andThen(Effect.all([files.remove(imageId), files.remove(smallKey(imageId))]), store.remove(ownerId, imageId)),
      { concurrency: 8, discard: true })
  })

export const ImagesHandlers = HttpApiBuilder.group(
  PocketPressApi,
  "images",
  Effect.fn(function* (handlers) {
    const store = yield* ImageStore
    const files = yield* ImageFiles
    const signUps = yield* SignUps
    const perHour = yield* Config.Int("IMAGE_UPLOADS_PER_HOUR").pipe(Config.withDefault(200))
    const uploads = makeLimiter(perHour, 3_600_000)
    const newUploads = makeLimiter(Math.ceil(perHour / 4), 3_600_000)
    return handlers.handleAll({
      upload: ({ params: { imageId }, payload }) =>
        Effect.gen(function* () {
          if (!files.enabled) return yield* off
          const user = yield* CurrentUser
          const newAccount = !signUps.isAdmin(user.email) && isNewAccount(user.createdAt)
          const wait = (newAccount ? newUploads : uploads).take(user.userId)
          if (wait > 0) return yield* new SlowDown({ retryAfterSeconds: wait, message: "You've added a lot of pictures in an hour. The rest will upload a little later." })
          const record = yield* store.reserve(user.userId, imageId, payload, newAccount ? NEW_ACCOUNT_IMAGE_STORAGE_BYTES : MAX_IMAGE_STORAGE_BYTES)
          if (record.ready) return ready
          return {
            state: "pending" as const,
            uploads: [files.upload(imageId, record.type, record.bytes), files.upload(smallKey(imageId), record.type, record.smallBytes)]
          }
        }),
      confirm: ({ params: { imageId } }) =>
        Effect.gen(function* () {
          if (!files.enabled) return yield* off
          const user = yield* CurrentUser
          const found = yield* store.get(user.userId, imageId)
          if (Option.isNone(found)) return yield* new ImageNotFound({ imageId })
          const record = found.value
          if (record.ready) return ready
          const [large, small] = yield* Effect.all([files.inspect(imageId), files.inspect(smallKey(imageId))], { concurrency: 2 })
          if (Option.isNone(large) || Option.isNone(small)) return yield* new ImageNotUploaded({ message: "The picture hasn't arrived yet." })
          const good = (file: { size: number; head: Uint8Array }, size: number) => file.size === size && sniffImage(file.head) === record.type
          if (!good(large.value, record.bytes) || !good(small.value, record.smallBytes)) {
            // The record stays, and keeps counting: an upload address may still be good for a few minutes.
            yield* Effect.all([files.remove(imageId), files.remove(smallKey(imageId))])
            return yield* new ImageRefused({ message: "That file isn't a picture PocketPress can keep." })
          }
          yield* store.markReady(user.userId, imageId)
          return ready
        })
    })
  })
)
