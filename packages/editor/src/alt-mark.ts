import { Mark, mergeAttributes } from "@tiptap/core"
import type { Node as PMNode } from "@tiptap/pm/model"
import { Plugin, PluginKey } from "@tiptap/pm/state"
import { newId } from "./ids.ts"

export interface AltInfo {
  altId: string
  from: number
  to: number
  options: Array<string>
  activeIndex: number
}

export interface AltMarkOptions {
  /** Called when the writer taps an alt span. The app opens the chip picker. */
  onOpen: (info: AltInfo) => void
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    alt: {
      /** Turn the current selection into an alt span (its text becomes option 1). */
      setAlt: (extraOptions?: Array<string>) => ReturnType
      chooseAltOption: (altId: string, index: number) => ReturnType
      addAltOption: (altId: string, text: string, activate?: boolean) => ReturnType
      removeAltOption: (altId: string, index: number) => ReturnType
      /** Keep the current text, drop the alternatives. */
      unsetAlt: (altId: string) => ReturnType
    }
  }
}

/** Locate an alt span by id. Spans never cross block boundaries. */
export const findAlt = (doc: PMNode, altId: string): AltInfo | null => {
  let found: AltInfo | null = null
  let text = ""
  doc.descendants((node, pos) => {
    if (found && pos > found.to) return false
    if (!node.isText) return true
    const m = node.marks.find((mk) => mk.type.name === "alt" && mk.attrs.altId === altId)
    if (!m) return false
    if (!found) {
      found = { altId, from: pos, to: pos + node.nodeSize, options: [...m.attrs.options], activeIndex: m.attrs.activeIndex }
    } else if (pos === found.to) {
      found.to = pos + node.nodeSize
    }
    text += node.text
    return false
  })
  if (!found) return null
  const info = found as AltInfo
  // The visible text is the truth for the active option (it may have been edited in place).
  info.activeIndex = Math.min(Math.max(0, info.activeIndex), info.options.length - 1)
  info.options[info.activeIndex] = text
  return info
}

export const AltMark = Mark.create<AltMarkOptions>({
  name: "alt",
  inclusive: false,
  excludes: "",

  addOptions() {
    return { onOpen: () => {} }
  },

  addAttributes() {
    return {
      altId: { default: null, parseHTML: (el) => el.getAttribute("data-alt-id") },
      options: {
        default: [],
        parseHTML: (el) => {
          try { return JSON.parse(el.getAttribute("data-options") ?? "[]") } catch { return [] }
        },
        renderHTML: (attrs) => ({ "data-options": JSON.stringify(attrs.options) })
      },
      activeIndex: {
        default: 0,
        parseHTML: (el) => Number(el.getAttribute("data-active") ?? 0),
        renderHTML: (attrs) => ({ "data-active": String(attrs.activeIndex) })
      }
    }
  },

  parseHTML() {
    return [{ tag: "span[data-alt-id]" }]
  },

  renderHTML({ HTMLAttributes, mark }) {
    const n = (mark.attrs.options as Array<string>).length
    return ["span", mergeAttributes(HTMLAttributes, {
      class: "pp-alt",
      "data-alt-id": mark.attrs.altId,
      "data-count": String(n)
    }), 0]
  },

  addCommands() {
    const rewrite = (altId: string, mutate: (info: AltInfo) => { options: Array<string>; activeIndex: number } | null) =>
      ({ state, tr, dispatch }: any) => {
        const info = findAlt(state.doc, altId)
        if (!info) return false
        const next = mutate(info)
        if (!next || next.options.length === 0) return false
        if (dispatch) {
          const type = state.schema.marks.alt
          const $from = state.doc.resolve(info.from)
          const keep = ($from.nodeAfter?.marks ?? []).filter((m: any) => m.type !== type)
          const mark = type.create({ altId, options: next.options, activeIndex: next.activeIndex })
          const text = next.options[next.activeIndex]!
          if (text.length === 0) return false
          tr.replaceWith(info.from, info.to, state.schema.text(text, [...keep, mark]))
        }
        return true
      }

    return {
      setAlt: (extraOptions = []) => ({ state, tr, dispatch }) => {
        const { from, to, empty } = state.selection
        if (empty || !state.selection.$from.sameParent(state.selection.$to)) return false
        const text = state.doc.textBetween(from, to)
        if (!text.trim()) return false
        if (dispatch) {
          const altId = newId("alt_")
          tr.removeMark(from, to, this.type)
          tr.addMark(from, to, this.type.create({ altId, options: [text, ...extraOptions], activeIndex: 0 }))
        }
        return true
      },
      chooseAltOption: (altId, index) =>
        rewrite(altId, (info) => (index >= 0 && index < info.options.length ? { options: info.options, activeIndex: index } : null)),
      addAltOption: (altId, text, activate = true) =>
        rewrite(altId, (info) => {
          const t = text.trim()
          if (!t || info.options.includes(t)) return null
          const options = [...info.options, t]
          return { options, activeIndex: activate ? options.length - 1 : info.activeIndex }
        }),
      removeAltOption: (altId, index) =>
        rewrite(altId, (info) => {
          if (info.options.length <= 1 || index < 0 || index >= info.options.length) return null
          const options = info.options.filter((_, i) => i !== index)
          const activeIndex = index === info.activeIndex ? 0 : info.activeIndex > index ? info.activeIndex - 1 : info.activeIndex
          return { options, activeIndex }
        }),
      unsetAlt: (altId) => ({ state, tr, dispatch }) => {
        const info = findAlt(state.doc, altId)
        if (!info) return false
        if (dispatch) tr.removeMark(info.from, info.to, this.type)
        return true
      }
    }
  },

  addProseMirrorPlugins() {
    const onOpen = () => this.options.onOpen
    return [
      new Plugin({
        key: new PluginKey("altTap"),
        props: {
          handleClick(view, pos, event) {
            const target = event.target as HTMLElement | null
            const span = target?.closest?.(".pp-alt") as HTMLElement | null
            const altId = span?.getAttribute("data-alt-id")
            if (!altId) return false
            const info = findAlt(view.state.doc, altId)
            if (!info || pos < info.from || pos > info.to) return false
            onOpen()(info)
            return false // let the caret land too; the picker is an overlay
          }
        }
      })
    ]
  }
})
