import type { Node as PMNode } from "@tiptap/pm/model"
import type { NodeView } from "@tiptap/pm/view"
import { activeVariant, imageIdOf, plainText, type Block } from "@pocketpress/schema"

/** What the app supplies to show an uploaded picture: the editor knows nothing about storage. */
export interface ImageViewOptions {
  /** Call `use` with an address to show (again whenever it changes), or null when there's none. Returns a cleanup. */
  readonly show: (imageId: string, use: (src: string | null) => void) => () => void
  /** The writer asked to edit the caption and description. */
  readonly open: (blockId: string) => void
}

/** A picture that isn't there yet (still uploading from another device) is asked for again this often. */
const RETRY_MS = 10_000

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  return e
}

export const imageView = (first: PMNode, options: ImageViewOptions): NodeView => {
  const dom = el("div", "pp-kept pp-image")
  const frame = el("div", "pp-image-frame")
  const img = el("img", "")
  const wait = el("p", "pp-image-wait")
  const caption = el("p", "pp-image-caption")
  const edit = el("button", "pp-image-edit")
  edit.type = "button"
  frame.append(img, wait)
  dom.append(frame, caption, edit)

  let node = first
  let retry: ReturnType<typeof setTimeout> | undefined
  let stop = () => {}
  let shown = ""

  const missing = () => {
    img.hidden = true
    wait.hidden = false
    wait.textContent = "This picture isn't here yet. It may still be uploading from another device."
  }
  img.onload = () => {
    img.hidden = false
    wait.hidden = true
  }
  img.onerror = () => {
    missing()
    clearTimeout(retry)
    const src = img.getAttribute("src")
    if (src) retry = setTimeout(() => { img.src = src }, RETRY_MS)
  }

  const draw = () => {
    const block = node.attrs.block as Block
    const id = imageIdOf(block.attrs)!
    const alt = typeof block.attrs?.["alt"] === "string" ? (block.attrs["alt"] as string) : ""
    const width = Number(block.attrs?.["width"]) || 4
    const height = Number(block.attrs?.["height"]) || 3
    dom.dataset.blockId = node.attrs.blockId as string
    dom.dataset.blockType = "image"
    frame.style.aspectRatio = `${width} / ${height}`
    // A tall picture is capped in height; narrow the frame with it so the shape holds.
    frame.style.maxWidth = `${(70 * width) / height}vh`
    img.width = width
    img.height = height
    img.alt = alt
    caption.textContent = plainText(activeVariant(block).content)
    caption.hidden = caption.textContent === ""
    edit.textContent = block.conflict ? "Two captions: pick one" : alt ? "Caption and description" : "Add a caption and description"
    if (id === shown) return
    shown = id
    stop()
    clearTimeout(retry)
    img.hidden = true
    wait.hidden = true
    stop = options.show(id, (src) => {
      if (src === null) return missing()
      img.src = src
    })
  }

  edit.onclick = () => options.open(node.attrs.blockId as string)
  draw()

  return {
    dom,
    update: (next) => {
      if (next.type !== node.type || !imageIdOf((next.attrs.block as Block).attrs)) return false
      node = next
      draw()
      return true
    },
    stopEvent: (event) => edit.contains(event.target as globalThis.Node),
    ignoreMutation: () => true,
    destroy: () => {
      stop()
      clearTimeout(retry)
    }
  }
}
