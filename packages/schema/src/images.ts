import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api"
import { Authentication } from "./auth.ts"
import { QuotaExceeded, SlowDown } from "./limits.ts"

/**
 * Pictures (docs/adr/0004). The phone resizes and re-encodes each one, then uploads two sizes
 * straight to storage: ask for addresses, PUT, confirm. An image block holds
 * `attrs: { imageId, width, height, alt }`; its address is worked out when shown, never stored.
 */

/** Longest side of the stored picture, and of its small copy. */
export const IMAGE_LONG_SIDE = 2000
export const IMAGE_SMALL_SIDE = 1000
/** One stored file, after resizing. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024
export const MAX_IMAGES_PER_POST = 50
/** Made on the phone, so a picture can be added offline. Long enough that nobody can guess another's. */
export const IMAGE_ID = /^img_[A-Za-z0-9_-]{16,40}$/
export const IMAGE_TYPES = ["image/webp", "image/jpeg"] as const

/** Where a stored picture and its small copy are. `base` has no trailing slash. */
export const imageUrl = (base: string, imageId: string, small = false): string => `${base}/${imageId}${small ? "-s" : ""}`

/** The image id of a block's attrs, when it holds a well-formed one. */
export const imageIdOf = (attrs: { readonly [k: string]: unknown } | undefined): string | undefined => {
  const id = attrs?.["imageId"]
  return typeof id === "string" && IMAGE_ID.test(id) ? id : undefined
}

const ImageId = Schema.String.check(Schema.isPattern(IMAGE_ID))
const Bytes = Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(MAX_IMAGE_BYTES))
const Side = Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(IMAGE_LONG_SIDE))

export const ImageUploadRequest = Schema.Struct({
  type: Schema.Literals(IMAGE_TYPES),
  bytes: Bytes,
  smallBytes: Bytes,
  width: Side,
  height: Side
})
export type ImageUploadRequest = typeof ImageUploadRequest.Type

/** One `PUT` of one file, with exactly these headers, before the address expires. */
export const UploadTarget = Schema.Struct({ url: Schema.String, headers: Schema.Record(Schema.String, Schema.String) })
export type UploadTarget = typeof UploadTarget.Type

export const ImageUpload = Schema.Struct({
  /** "ready": stored already, nothing to send. */
  state: Schema.Literals(["pending", "ready"]),
  /** The picture, then its small copy. Empty when ready. */
  uploads: Schema.Array(UploadTarget)
})
export type ImageUpload = typeof ImageUpload.Type

/** This server has nowhere to keep pictures. */
export class ImagesOff extends Schema.TaggedError<ImagesOff>()("ImagesOff", { message: Schema.String }, { httpApiStatus: 403 }) {}
/** No such picture for this account (or the id is someone else's). */
export class ImageNotFound extends Schema.TaggedError<ImageNotFound>()("ImageNotFound", { imageId: Schema.String }, { httpApiStatus: 404 }) {}
/** Confirmed before the files arrived: upload them again. */
export class ImageNotUploaded extends Schema.TaggedError<ImageNotUploaded>()("ImageNotUploaded", { message: Schema.String }, { httpApiStatus: 409 }) {}
/** What arrived isn't the picture that was announced. */
export class ImageRefused extends Schema.TaggedError<ImageRefused>()("ImageRefused", { message: Schema.String }, { httpApiStatus: 422 }) {}

export class ImagesApi extends HttpApiGroup.make("images")
  .add(
    HttpApiEndpoint.post("upload", "/images/:imageId/upload", {
      params: { imageId: ImageId },
      payload: ImageUploadRequest,
      success: ImageUpload,
      error: [ImagesOff, ImageNotFound, QuotaExceeded, SlowDown]
    }),
    HttpApiEndpoint.post("confirm", "/images/:imageId/confirm", {
      params: { imageId: ImageId },
      success: ImageUpload,
      error: [ImagesOff, ImageNotFound, ImageNotUploaded, ImageRefused]
    })
  )
  .middleware(Authentication)
{}
