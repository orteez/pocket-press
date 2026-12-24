import { Mark, mergeAttributes } from "@tiptap/core"
import type { Node as PMNode } from "@tiptap/pm/model"
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state"
import { Decoration, DecorationSet } from "@tiptap/pm/view"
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

/**
 * A phrase the writer is giving an alternative to. Nothing in the document changes until there is
 * one, so closing without typing leaves no mark, no undo step and nothing to sync.
 */
export interface PendingAlt {
  blockId: string
  from: number
  to: number
  text: string
}

export const pendingAltKey = new PluginKey<PendingAlt | null>("pendingAlt")

/** Where the pending phrase is now. A sync may have replaced its block, so look for the words again. */
const relocate = (doc: PMNode, p: PendingAlt, from: number, to: number): PendingAlt | null => {
  if (from < to && to <= doc.content.size && doc.textBetween(from, to) === p.text) return { ...p, from, to }
  let best: PendingAlt | null = null
  doc.forEach((block, offset) => {
    if (block.attrs.blockId !== p.blockId) return
    block.descendants((node, pos) => {
      if (!node.isTextblock) return true
      const start = offset + pos + 2
      const text = node.textBetween(0, node.content.size, undefined, " ")
      for (let i = text.indexOf(p.text); i >= 0; i = text.indexOf(p.text, i + 1)) {
        if (!best || Math.abs(start + i - p.from) < Math.abs(best.from - p.from)) best = { ...p, from: start + i, to: start + i + p.text.length }
      }
      return false
    })
  })
  return best
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    alt: {
      /** Turn the current selection into an alt span (its text becomes option 1). */
      setAlt: (extraOptions?: Array<string>) => ReturnType
      /** Hold the selection as a `PendingAlt` and put the caret after it. */
      startAlt: () => ReturnType
      /** Mark the pending phrase with `text` as its alternative, shown in its place if `activate`. One undo step. */
      commitAlt: (altId: string, text: string, activate?: boolean) => ReturnType
      cancelAlt: () => ReturnType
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
      startAlt: () => ({ state, tr, dispatch }) => {
        const { from, to, empty, $from, $to } = state.selection
        if (empty || !$from.sameParent($to) || $from.depth < 1) return false
        // An existing phrase keeps its alternatives: marking over it would drop them.
        if (state.doc.rangeHasMark(from, to, this.type)) return false
        const text = state.doc.textBetween(from, to)
        const blockId = $from.node(1).attrs.blockId as string | undefined
        if (!text.trim() || !blockId) return false
        if (dispatch) tr.setMeta(pendingAltKey, { blockId, from, to, text }).setSelection(TextSelection.create(tr.doc, to))
        return true
      },
      commitAlt: (altId, option, activate = true) => ({ state, tr, dispatch }) => {
        const pending = pendingAltKey.getState(state)
        const t = option.trim()
        if (!pending || !t || t === pending.text.trim()) return false
        if (dispatch) {
          const { from, to, text } = pending
          const mark = this.type.create({ altId, options: [text, t], activeIndex: activate ? 1 : 0 })
          tr.addMark(from, to, mark)
          if (activate) {
            const keep = (state.doc.resolve(from).nodeAfter?.marks ?? []).filter((m) => m.type !== this.type)
            tr.replaceWith(from, to, state.schema.text(t, [...keep, mark]))
          }
          tr.setMeta(pendingAltKey, null)
        }
        return true
      },
      cancelAlt: () => ({ tr, dispatch }) => {
        if (dispatch) tr.setMeta(pendingAltKey, null)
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
      new Plugin<PendingAlt | null>({
        key: pendingAltKey,
        state: {
          init: () => null,
          apply: (tr, pending) => {
            const next = tr.getMeta(pendingAltKey) as PendingAlt | null | undefined
            if (next !== undefined) return next
            if (!pending || !tr.docChanged) return pending
            return relocate(tr.doc, pending, tr.mapping.map(pending.from, 1), tr.mapping.map(pending.to, -1))
          }
        },
        props: {
          decorations: (state) => {
            const p = pendingAltKey.getState(state)
            return p ? DecorationSet.create(state.doc, [Decoration.inline(p.from, p.to, { class: "pp-alt-pending" })]) : null
          }
        }
      }),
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
