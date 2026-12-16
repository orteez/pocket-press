import { Node, type NodeViewRendererProps } from "@tiptap/core"
import type { Node as PMNode } from "@tiptap/pm/model"
import { Plugin, PluginKey, type EditorState, type Transaction } from "@tiptap/pm/state"
import { Decoration, DecorationSet, type EditorView, type NodeView, type ViewMutationRecord } from "@tiptap/pm/view"
import { MAX_VARIANTS, type AiMode, type TextRun, type Variant } from "@pocketpress/schema"
import { nodeToRuns, runsToContent, type TextBlockType, type VariantBlockAttrs } from "./convert.ts"
import { attachSwipe } from "./gesture.ts"
import { newId, nowIso } from "./ids.ts"

/** Transactions carrying this meta already set rev/ids themselves. */
export const INTERNAL = "pp-internal"

export interface VariantBlockOptions {
  /** Tap on the variant label: the app opens the variant sheet for the block at `pos`. */
  onOpenVariants: (pos: number) => void
  /** Adding a variant hit MAX_VARIANTS: the app should ask which to drop. */
  onVariantLimit: (pos: number) => void
  /** Called after the active variant changes (haptics hook). */
  onVariantChange: () => void
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    variantBlock: {
      cycleVariant: (step: 1 | -1, pos?: number) => ReturnType
      setActiveVariant: (variantId: string, pos?: number) => ReturnType
      /** Add a variant (default: a copy of the current text, so the writer can edit it) and switch to it. */
      addVariant: (init?: { content?: Array<TextRun>; source?: "human" | "ai"; mode?: AiMode; activate?: boolean }, pos?: number) => ReturnType
      dropVariant: (variantId: string, pos?: number) => ReturnType
      /** Enter in a list: next item, or leave the list from an empty last item. False elsewhere. */
      listEnter: () => ReturnType
      /** Backspace at the very start of a list: turn it back into a paragraph. False elsewhere. */
      listBackspace: () => ReturnType
      setBlockType: (type: TextBlockType, level?: number, ordered?: boolean) => ReturnType
    }
  }
}

/** Position of the top-level block holding the selection, or the given pos. */
const blockPos = (state: EditorState, pos?: number): number | null => {
  if (pos !== undefined) return state.doc.nodeAt(pos)?.type.name === "variantBlock" ? pos : null
  const $from = state.selection.$from
  if ($from.depth < 1) return null
  const p = $from.before(1)
  return state.doc.nodeAt(p)?.type.name === "variantBlock" ? p : null
}

/** The block's variants with the live text folded into the active one. */
const liveVariants = (node: PMNode): Array<Variant> => {
  const a = node.attrs as VariantBlockAttrs
  const live = nodeToRuns(node)
  return a.variants.map((v) => (v.id === a.activeId ? { ...v, content: live } : v))
}

const switchTo = (tr: Transaction, pos: number, variants: Array<Variant>, targetId: string) => {
  const node = tr.doc.nodeAt(pos)!
  const a = node.attrs as VariantBlockAttrs
  const target = variants.find((v) => v.id === targetId)!
  const schema = tr.doc.type.schema
  const content = runsToContent(target.content).map((j) => schema.nodeFromJSON(j))
  tr.replaceWith(pos + 1, pos + node.nodeSize - 1, content)
  tr.setNodeMarkup(pos, undefined, { ...a, variants, activeId: targetId, rev: a.rev + 1, conflict: false })
  tr.setMeta(INTERNAL, true)
}

export const VariantBlock = Node.create<VariantBlockOptions>({
  name: "variantBlock",
  group: "block",
  content: "inline*",
  priority: 1000,
  defining: true,

  addOptions() {
    return { onOpenVariants: () => {}, onVariantLimit: () => {}, onVariantChange: () => {} }
  },

  addAttributes() {
    return {
      blockId: { default: null, rendered: false },
      blockType: { default: "paragraph", rendered: false },
      level: { default: 2, rendered: false },
      ordered: { default: false, rendered: false },
      variants: { default: [], rendered: false },
      activeId: { default: null, rendered: false },
      rev: { default: 0, rendered: false },
      conflict: { default: false, rendered: false }
    }
  },

  parseHTML() {
    return [
      { tag: "p", attrs: { blockType: "paragraph" } },
      ...[1, 2, 3, 4].map((level) => ({ tag: `h${level}`, attrs: { blockType: "heading", level: Math.min(Math.max(level, 2), 3) } })),
      { tag: "blockquote", attrs: { blockType: "quote" }, contentElement: (el: HTMLElement) => el.querySelector("p") ?? el }
    ]
  },

  renderHTML({ node }) {
    const a = node.attrs as VariantBlockAttrs
    if (a.blockType === "heading") return [`h${a.level}`, 0]
    if (a.blockType === "quote") return ["blockquote", 0]
    if (a.blockType === "list") return [a.ordered ? "ol" : "ul", ["li", 0]]
    return ["p", 0]
  },

  addCommands() {
    return {
      cycleVariant: (step, pos) => ({ state, tr, dispatch }) => {
        const p = blockPos(state, pos)
        if (p === null) return false
        const node = state.doc.nodeAt(p)!
        const variants = liveVariants(node)
        if (variants.length < 2) return false
        const i = Math.max(0, variants.findIndex((v) => v.id === node.attrs.activeId))
        const target = variants[(i + step + variants.length) % variants.length]!
        if (dispatch) switchTo(tr, p, variants, target.id)
        return true
      },
      setActiveVariant: (variantId, pos) => ({ state, tr, dispatch }) => {
        const p = blockPos(state, pos)
        if (p === null) return false
        const node = state.doc.nodeAt(p)!
        const variants = liveVariants(node)
        if (!variants.some((v) => v.id === variantId)) return false
        if (variantId === node.attrs.activeId) {
          // Picking the current version still resolves a sync conflict.
          if (dispatch && node.attrs.conflict) tr.setNodeMarkup(p, undefined, { ...node.attrs, conflict: false }).setMeta(INTERNAL, true)
          return true
        }
        if (dispatch) switchTo(tr, p, variants, variantId)
        return true
      },
      addVariant: (init = {}, pos) => ({ state, tr, dispatch }) => {
        const p = blockPos(state, pos)
        if (p === null) return false
        const node = state.doc.nodeAt(p)!
        const variants = liveVariants(node)
        if (variants.length >= MAX_VARIANTS) {
          if (dispatch) this.options.onVariantLimit(p)
          return false
        }
        const v: Variant = {
          id: newId("v_"),
          content: init.content ?? nodeToRuns(node),
          source: init.source ?? "human",
          ...(init.mode ? { mode: init.mode } : {}),
          createdAt: nowIso()
        }
        if (dispatch) {
          const all = [...variants, v]
          if (init.activate === false) {
            const a = node.attrs as VariantBlockAttrs
            tr.setNodeMarkup(p, undefined, { ...a, variants: all, rev: a.rev + 1 })
            tr.setMeta(INTERNAL, true)
          } else {
            switchTo(tr, p, all, v.id)
          }
        }
        return true
      },
      dropVariant: (variantId, pos) => ({ state, tr, dispatch }) => {
        const p = blockPos(state, pos)
        if (p === null) return false
        const node = state.doc.nodeAt(p)!
        const variants = liveVariants(node)
        if (variants.length <= 1 || !variants.some((v) => v.id === variantId)) return false
        if (dispatch) {
          const rest = variants.filter((v) => v.id !== variantId)
          const a = node.attrs as VariantBlockAttrs
          if (a.activeId === variantId) {
            const i = variants.findIndex((v) => v.id === variantId)
            switchTo(tr, p, rest, rest[Math.min(i, rest.length - 1)]!.id)
          } else {
            tr.setNodeMarkup(p, undefined, { ...a, variants: rest, rev: a.rev + 1 })
            tr.setMeta(INTERNAL, true)
          }
        }
        return true
      },
      listEnter: () => ({ state, chain }) => {
        const { selection } = state
        const $from = selection.$from
        const block = $from.parent
        if (!selection.empty || block.type.name !== "variantBlock" || block.attrs.blockType !== "list") return false
        const before = $from.nodeBefore
        const atLineStart = $from.parentOffset === 0 || before?.type.name === "hardBreak"
        const atEnd = $from.parentOffset === block.content.size
        if (atLineStart && atEnd) {
          // An empty last item: the list is over.
          if ($from.parentOffset === 0) return chain().setBlockType("paragraph").run()
          return chain().deleteRange({ from: $from.pos - 1, to: $from.pos }).splitBlock().setBlockType("paragraph").run()
        }
        return chain().setHardBreak().run()
      },
      listBackspace: () => ({ state, chain }) => {
        const { selection } = state
        const $from = selection.$from
        if (!selection.empty || $from.parentOffset !== 0) return false
        if ($from.parent.type.name !== "variantBlock" || $from.parent.attrs.blockType !== "list") return false
        return chain().setBlockType("paragraph").run()
      },
      setBlockType: (type, level = 2, ordered = false) => ({ state, tr, dispatch }) => {
        const p = blockPos(state)
        if (p === null) return false
        if (dispatch) {
          const a = state.doc.nodeAt(p)!.attrs as VariantBlockAttrs
          tr.setNodeMarkup(p, undefined, { ...a, blockType: type, level, ordered, rev: a.rev + 1 })
          tr.setMeta(INTERNAL, true)
        }
        return true
      }
    }
  },

  addKeyboardShortcuts() {
    return {
      Enter: () => this.editor.commands.listEnter(),
      Backspace: () => this.editor.commands.listBackspace(),
      "Alt-ArrowRight": () => this.editor.commands.cycleVariant(1),
      "Alt-ArrowLeft": () => this.editor.commands.cycleVariant(-1)
    }
  },

  addNodeView() {
    return (props) => new VariantBlockView(props, this.options)
  },

  addProseMirrorPlugins() {
    return [blockIntegrityPlugin(), listMarkersPlugin()]
  }
})

/**
 * Keeps blocks well-formed after any edit:
 *  - every block has a unique blockId (Enter/paste duplicate attrs; the copy becomes a fresh block)
 *  - every block has at least one variant and a valid activeId
 *  - `rev` goes up whenever a block's content changes (the AI stale guard and sync rely on it)
 */
const blockIntegrityPlugin = () =>
  new Plugin({
    key: new PluginKey("variantBlockIntegrity"),
    appendTransaction(transactions, oldState, newState) {
      if (!transactions.some((t) => t.docChanged)) return null
      const internal = transactions.every((t) => !t.docChanged || t.getMeta(INTERNAL))

      const old = new Map<string, PMNode>()
      oldState.doc.forEach((n) => {
        if (n.attrs.blockId) old.set(n.attrs.blockId as string, n)
      })

      const tr = newState.tr
      const seen = new Set<string>()
      newState.doc.forEach((node, pos) => {
        const isBlock = node.type.name === "variantBlock"
        if (!isBlock && node.type.name !== "horizontalRule") return
        const id = node.attrs.blockId as string | null
        if (!isBlock) {
          if (!id || seen.has(id)) tr.setNodeMarkup(pos, undefined, { ...node.attrs, blockId: newId("b_") })
          else seen.add(id)
          return
        }
        const a = node.attrs as VariantBlockAttrs
        if (!id || seen.has(id)) {
          const vid = newId("v_")
          tr.setNodeMarkup(pos, undefined, {
            blockId: newId("b_"),
            // Enter at the end of a heading starts a paragraph (the split copies the id). A block
            // with no id at all was pasted, and keeps the type it came in with.
            blockType: id && a.blockType === "heading" ? "paragraph" : a.blockType,
            level: a.level,
            ordered: a.ordered,
            variants: [{ id: vid, content: [], source: "human", createdAt: nowIso() }],
            activeId: vid,
            rev: 0,
            conflict: false
          } satisfies VariantBlockAttrs)
          return
        }
        seen.add(id)
        let next: VariantBlockAttrs | null = null
        if (a.variants.length === 0 || !a.variants.some((v) => v.id === a.activeId)) {
          const vid = a.activeId ?? newId("v_")
          const variants = a.variants.length === 0
            ? [{ id: vid, content: [], source: "human" as const, createdAt: nowIso() }]
            : a.variants
          next = { ...a, variants, activeId: a.variants.length === 0 ? vid : variants[0]!.id }
        }
        const prev = old.get(id)
        if (!internal && prev && prev.content !== node.content && !prev.content.eq(node.content) && prev.attrs.rev === a.rev) {
          next = { ...(next ?? a), rev: a.rev + 1 }
        }
        if (next) tr.setNodeMarkup(pos, undefined, next)
      })
      if (!tr.docChanged) return null
      return tr.setMeta(INTERNAL, true).setMeta("addToHistory", false)
    }
  })

/**
 * Bullets and numbers for list blocks, drawn before each line (the block start and after every
 * line break). They're decorations, so they're not part of the text: nothing to select, copy
 * or save.
 */
const listMarkersPlugin = () =>
  new Plugin({
    key: new PluginKey("listMarkers"),
    props: {
      decorations(state) {
        const decos: Array<Decoration> = []
        state.doc.forEach((node, pos) => {
          if (node.type.name !== "variantBlock" || node.attrs.blockType !== "list") return
          const ordered = node.attrs.ordered === true
          let n = 0
          const marker = (at: number) => {
            n++
            const label = ordered ? `${n}.` : "\u2022"
            decos.push(Decoration.widget(at, () => {
              const el = document.createElement("span")
              el.className = "pp-marker"
              el.setAttribute("contenteditable", "false")
              el.textContent = label
              return el
            }, { side: -1, key: `m${ordered ? "o" : "b"}${pos}-${n}` }))
          }
          marker(pos + 1)
          node.forEach((child, offset) => {
            if (child.type.name === "hardBreak") marker(pos + 1 + offset + child.nodeSize)
          })
        })
        return DecorationSet.create(state.doc, decos)
      }
    }
  })

const SOURCE_LABEL = (v: Variant, i: number): string =>
  v.source === "ai" ? `AI${v.mode ? ` · ${v.mode}` : ""}` : v.id.includes("~") ? "Other device" : i === 0 ? "Original" : `Mine ${i + 1}`

class VariantBlockView implements NodeView {
  dom: HTMLElement
  contentDOM: HTMLElement
  private track: HTMLElement
  private meta: HTMLElement
  private node: PMNode
  private view: EditorView
  private getPos: () => number | undefined
  private detach: () => void

  constructor(props: NodeViewRendererProps, private options: VariantBlockOptions) {
    this.node = props.node
    this.view = props.view
    this.getPos = props.getPos as () => number | undefined
    const a = this.node.attrs as VariantBlockAttrs

    this.dom = document.createElement("div")
    this.dom.className = "pp-block"
    this.track = document.createElement("div")
    this.track.className = "pp-track"
    this.contentDOM = document.createElement(a.blockType === "heading" ? `h${a.level}` : a.blockType === "quote" ? "blockquote" : "p")
    this.contentDOM.className = "pp-content"
    this.track.appendChild(this.contentDOM)
    this.meta = document.createElement("div")
    this.meta.className = "pp-meta"
    this.meta.contentEditable = "false"
    this.dom.append(this.track, this.meta)
    this.meta.addEventListener("click", this.onMetaClick)
    this.render()

    this.detach = attachSwipe(this.dom, this.track, {
      count: () => (this.node.attrs.variants as Array<Variant>).length,
      hasSelection: () => {
        const sel = this.view.state.selection
        const pos = this.getPos()
        if (sel.empty || pos === undefined) return false
        return sel.from < pos + this.node.nodeSize && sel.to > pos
      },
      onCommit: (step) => this.cycle(step)
    })
  }

  private cycle(step: 1 | -1) {
    const pos = this.getPos()
    if (pos === undefined) return
    const { state } = this.view
    const node = state.doc.nodeAt(pos)
    if (!node || node.type.name !== "variantBlock") return
    const variants = liveVariants(node)
    if (variants.length < 2) return
    const i = Math.max(0, variants.findIndex((v) => v.id === node.attrs.activeId))
    const tr = state.tr
    switchTo(tr, pos, variants, variants[(i + step + variants.length) % variants.length]!.id)
    this.view.dispatch(tr)
  }

  private onMetaClick = (e: MouseEvent) => {
    const btn = (e.target as HTMLElement).closest("button")
    if (!btn) return
    e.preventDefault()
    const action = btn.dataset.action
    if (action === "prev") this.cycle(-1)
    else if (action === "next") this.cycle(1)
    else if (action === "open") {
      const pos = this.getPos()
      if (pos !== undefined) this.options.onOpenVariants(pos)
    }
  }

  private lastActive: string | null = null

  private render() {
    const a = this.node.attrs as VariantBlockAttrs
    const n = a.variants.length
    this.dom.dataset.blockType = a.blockType
    this.dom.dataset.ordered = String(a.blockType === "list" && a.ordered)
    if (a.blockId) this.dom.dataset.blockId = a.blockId
    this.dom.dataset.count = String(n)
    this.dom.classList.toggle("pp-has-variants", n > 1)
    this.dom.classList.toggle("pp-conflict", a.conflict)
    if (this.lastActive !== null && this.lastActive !== a.activeId) this.options.onVariantChange()
    this.lastActive = a.activeId
    if (n <= 1 && !a.conflict) {
      this.meta.replaceChildren()
      return
    }
    const i = Math.max(0, a.variants.findIndex((v) => v.id === a.activeId))
    const active = a.variants[i]!
    const dots = a.variants
      .map((v, j) => `<span class="pp-dot${j === i ? " is-active" : ""}${v.source === "ai" ? " is-ai" : ""}"></span>`)
      .join("")
    // Two quiet parts: a thin pager in the left margin (always there, easy to ignore) and a small
    // pill with the arrows and the source, which only shows while the writer is in this block.
    this.meta.innerHTML =
      `<button type="button" class="pp-pager${active.source === "ai" ? " is-ai" : ""}" data-action="open" aria-label="Show all variants">${dots}</button>` +
      `<span class="pp-pill${active.source === "ai" ? " is-ai" : ""}${active.stale ? " is-stale" : ""}">` +
      `<button type="button" class="pp-nav" data-action="prev" aria-label="Previous variant">‹</button>` +
      `<button type="button" class="pp-label" data-action="open" aria-label="Show all variants"><span class="pp-label-text">${a.conflict ? "Pick one · " : ""}${escapeHtml(SOURCE_LABEL(active, i))}${active.stale ? " · stale" : ""}</span></button>` +
      `<button type="button" class="pp-nav" data-action="next" aria-label="Next variant">›</button></span>`
  }

  update(node: PMNode) {
    if (node.type !== this.node.type) return false
    if (node.attrs.blockType !== this.node.attrs.blockType || node.attrs.level !== this.node.attrs.level) return false
    // Bullets to numbers: the markers are decorations, but `data-ordered` on the wrapper is ours.
    if (node.attrs.ordered !== this.node.attrs.ordered) { this.node = node; this.render(); return true }
    this.node = node
    this.render()
    return true
  }

  stopEvent(e: Event) {
    return this.meta.contains(e.target as globalThis.Node)
  }

  ignoreMutation(m: ViewMutationRecord) {
    if (m.type === "selection") return false
    return !this.contentDOM.contains(m.target)
  }

  destroy() {
    this.detach()
    this.meta.removeEventListener("click", this.onMetaClick)
  }
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
