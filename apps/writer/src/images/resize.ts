import { IMAGE_LONG_SIDE, IMAGE_SMALL_SIDE, MAX_IMAGE_BYTES } from "@pocketpress/schema"
import type { ImageRecord } from "./store.ts"

/** A picture ready to keep: at most IMAGE_LONG_SIDE, re-encoded (which drops where it was taken). */
export type Prepared = Pick<ImageRecord, "type" | "width" | "height" | "small"> & { readonly large: ArrayBuffer }

export class ImageProblem extends Error {}

/** `width` x `height` scaled down, never up, so the longer side is at most `long`. */
export const fit = (width: number, height: number, long: number): { width: number; height: number } => {
  const scale = Math.min(1, long / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

const draw = (from: CanvasImageSource, size: { width: number; height: number }, background: string | null) => {
  const canvas = document.createElement("canvas")
  canvas.width = size.width
  canvas.height = size.height
  const context = canvas.getContext("2d")
  if (!context) throw new ImageProblem("This phone couldn't prepare that picture.")
  if (background) {
    context.fillStyle = background
    context.fillRect(0, 0, size.width, size.height)
  }
  context.drawImage(from, 0, 0, size.width, size.height)
  return canvas
}

const toBlob = (canvas: HTMLCanvasElement, type: string, quality: number) =>
  new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new ImageProblem("This phone couldn't prepare that picture."))), type, quality))

const shrink = async (file: Blob): Promise<Prepared> => {
  if (file.type === "image/svg+xml" || file.type === "image/gif") {
    throw new ImageProblem("GIF and SVG pictures aren't supported. Use a photo, PNG, JPEG or WebP.")
  }
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" })
  } catch {
    throw new ImageProblem("This phone can't open that picture. Try saving it as JPEG first.")
  }
  try {
    const size = fit(bitmap.width, bitmap.height, IMAGE_LONG_SIDE)
    let type: Prepared["type"] = "image/webp"
    let canvas = draw(bitmap, size, null)
    let large = await toBlob(canvas, type, 0.82)
    // Safari's canvas hands back a PNG when asked for WebP: use JPEG, on white where it was clear.
    if (large.type !== type) {
      type = "image/jpeg"
      canvas = draw(bitmap, size, "#fff")
      large = await toBlob(canvas, type, 0.85)
    }
    for (const quality of [0.7, 0.5]) if (large.size > MAX_IMAGE_BYTES) large = await toBlob(canvas, type, quality)
    if (large.size > MAX_IMAGE_BYTES) throw new ImageProblem("That picture is too big even after shrinking it.")
    const small = await toBlob(draw(canvas, fit(size.width, size.height, IMAGE_SMALL_SIDE), null), type, 0.82)
    return { type, ...size, large: await large.arrayBuffer(), small: await small.arrayBuffer() }
  } finally {
    bitmap.close()
  }
}

let queue: Promise<unknown> = Promise.resolve()
/** One at a time: decoding several camera photos together can run a phone out of memory. */
export const prepareImage = (file: Blob): Promise<Prepared> => {
  const next = queue.then(() => shrink(file))
  queue = next.catch(() => {})
  return next
}
