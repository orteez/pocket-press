import { Node, type NodeViewRendererProps } from "@tiptap/core"
import type { Node as PMNode } from "@tiptap/pm/model"
import { NodeSelection, Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state"
import { Decoration, DecorationSet, type EditorView, type NodeView, type ViewMutationRecord } from "@tiptap/pm/view"
import { MAX_VARIANTS, plainText, type AiMode, type TextRun, type Variant } from "@pocketpress/schema"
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
  /** Called when pressing ArrowUp at the very top of the document (or Backspace in an empty first block) to focus the title. */
  onExitTop?: () => void
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    variantBlock: {
      /** Swap the block with the caret (or the blocks selected) with the one above (-1) or below (1). */
      moveBlock: (step: 1 | -1) => ReturnType
      cycleVariant: (step: 1 | -1, pos?: number) => ReturnType
      setActiveVariant: (variantId: string, pos?: number) => ReturnType
      /** Add a variant (default: a copy of the current text, so the writer can edit it) and switch to it. */
      addVariant: (init?: { content?: Array<TextRun>; source?: "human" | "ai"; mode?: AiMode; /** Written for text that has changed since. */ stale?: boolean; activate?: boolean }, pos?: number) => ReturnType
      dropVariant: (variantId: string, pos?: number) => ReturnType
      /** Put a dropped variant back where it was (undo for `dropVariant`), active again if it was. */
      restoreVariant: (variant: Variant, index: number, activate: boolean, pos?: number) => ReturnType
      /** Enter in a list: next item, split on empty middle item, or leave on empty last item. False elsewhere. */
      listEnter: () => ReturnType
      /** Backspace at the very start of a list/heading/quote: turn it back into a paragraph. False elsewhere. */
      listBackspace: () => ReturnType
      /** Insert a horizontal divider block and move the caret into a fresh paragraph below it. */
      insertDivider: () => ReturnType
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

const freshParagraphAttrs = (): VariantBlockAttrs => {
  const vid = newId("v_")
  return {
    blockId: newId("b_"),
    blockType: "paragraph",
    level: 2,
    ordered: false,
    variants: [{ id: vid, content: [], source: "human", createdAt: nowIso() }],
    activeId: vid,
    rev: 0,
    conflict: false,
    blockAttrs: null
  }
}

const switchTo = (tr: Transaction, pos: number, variants: Array<Variant>, targetId: string) => {
  const node = tr.doc.nodeAt(pos)!
  const a = node.attrs as VariantBlockAttrs
  const target = variants.find((v) => v.id === targetId)!
  const schema = tr.doc.type.schema
  const prevSel = tr.selection
  const inBlock = prevSel.from >= pos + 1 && prevSel.to <= pos + node.nodeSize - 1
  const relOffset = inBlock ? prevSel.from - (pos + 1) : null
  const content = runsToContent(target.content).map((j) => schema.nodeFromJSON(j))
  tr.replaceWith(pos + 1, pos + node.nodeSize - 1, content)
  tr.setNodeMarkup(pos, undefined, { ...a, variants, activeId: targetId, rev: a.rev + 1, conflict: false })
  if (relOffset !== null) {
    const updated = tr.doc.nodeAt(pos)
    if (updated) {
      const targetPos = pos + 1 + Math.min(relOffset, updated.content.size)
      tr.setSelection(TextSelection.near(tr.doc.resolve(targetPos)))
    }
  }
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
      conflict: { default: false, rendered: false },
      blockAttrs: { default: null, rendered: false }
    }
  },

  parseHTML() {
    return [
      { tag: "p", attrs: { blockType: "paragraph" } },
      ...[1, 2, 3, 4].map((level) => ({ tag: `h${level}`, attrs: { blockType: "heading", level: Math.min(Math.max(level, 2), 3) } })),
      { tag: "blockquote", attrs: { blockType: "quote" }, contentElement: (el: HTMLElement) => el.querySelector("p") ?? el },
      { tag: 'div[data-pp-list="bullet"]', attrs: { blockType: "list", ordered: false } },
      { tag: 'div[data-pp-list="ordered"]', attrs: { blockType: "list", ordered: true } },
      { tag: "ul", attrs: { blockType: "list", ordered: false } },
      { tag: "ol", attrs: { blockType: "list", ordered: true } }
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
      // The neighbour is what moves, over to the other side: the caret's own block is never
      // rebuilt, so a phone's keyboard carries on where it was.
      moveBlock: (step) => ({ tr, dispatch }) => {
        const { doc, selection } = tr
        const first = selection.$from.index(0)
        // A selected picture or divider is one block, though the selection ends after it.
        const last = selection instanceof NodeSelection ? first : selection.$to.index(0)
        const other = step < 0 ? first - 1 : last + 1
        if (other < 0 || other >= doc.childCount) return false
        if (dispatch) {
          const starts: Array<number> = []
          doc.forEach((_, offset) => starts.push(offset))
          const node = doc.child(other)
          const from = starts[other]!
          // Where the selected blocks begin, or where they end once the one above is gone.
          const to = step < 0 ? (starts[last + 1] ?? doc.content.size) - node.nodeSize : starts[first]!
          tr.delete(from, from + node.nodeSize).insert(to, node).scrollIntoView()
        }
        return true
      },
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
          ...(init.stale ? { stale: true } : {}),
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
      restoreVariant: (variant, index, activate, pos) => ({ state, tr, dispatch }) => {
        const p = blockPos(state, pos)
        if (p === null) return false
        const node = state.doc.nodeAt(p)!
        const variants = liveVariants(node)
        if (variants.length >= MAX_VARIANTS || variants.some((v) => v.id === variant.id)) return false
        if (dispatch) {
          const all = [...variants]
          all.splice(Math.max(0, Math.min(index, all.length)), 0, variant)
          if (activate) {
            switchTo(tr, p, all, variant.id)
          } else {
            const a = node.attrs as VariantBlockAttrs
            tr.setNodeMarkup(p, undefined, { ...a, variants: all, rev: a.rev + 1 })
            tr.setMeta(INTERNAL, true)
          }
        }
        return true
      },
      listEnter: () => ({ state, tr, dispatch, chain }) => {
        const { selection } = state
        const $from = selection.$from
        const block = $from.parent
        if (!selection.empty || block.type.name !== "variantBlock" || block.attrs.blockType !== "list") return false
        const before = $from.nodeBefore
        const after = $from.nodeAfter
        const atLineStart = $from.parentOffset === 0 || before?.type.name === "hardBreak"
        const atEnd = $from.parentOffset === block.content.size
        if (atLineStart && atEnd) {
          // An empty last item: the list is over.
          if ($from.parentOffset === 0) return chain().setBlockType("paragraph").run()
          return chain().deleteRange({ from: $from.pos - 1, to: $from.pos }).splitBlock().setBlockType("paragraph").run()
        }
        if (atLineStart && after?.type.name === "hardBreak") {
          // An empty item before more items: break out into a plain paragraph between the two halves.
          if (dispatch) {
            const p = $from.before(1)
            const schema = state.schema
            const blockType = schema.nodes.variantBlock!
            const para = blockType.create(freshParagraphAttrs())
            if ($from.parentOffset === 0) {
              // Empty first item: strip leading break and insert a paragraph above the list.
              tr.delete($from.pos, $from.pos + after.nodeSize)
              tr.insert(p, para)
              tr.setSelection(TextSelection.create(tr.doc, p + 1))
            } else {
              // Empty middle item: keep head items in this list, insert paragraph, move tail items to a new list.
              const tailFrag = block.content.cut($from.parentOffset + after.nodeSize)
              const tailVid = newId("v_")
              const tailList = blockType.create(
                {
                  ...freshParagraphAttrs(),
                  blockType: "list",
                  ordered: block.attrs.ordered === true,
                  variants: [{ id: tailVid, content: [], source: "human", createdAt: nowIso() }],
                  activeId: tailVid
                },
                tailFrag
              )
              const headEnd = $from.pos - (before?.nodeSize ?? 0)
              const blockEnd = p + block.nodeSize - 1
              tr.delete(headEnd, blockEnd)
              const insertAt = tr.mapping.map(p + block.nodeSize)
              tr.insert(insertAt, [para, tailList])
              tr.setSelection(TextSelection.create(tr.doc, insertAt + 1))
            }
          }
          return true
        }
        return chain().setHardBreak().run()
      },
      listBackspace: () => ({ state, chain }) => {
        const { selection } = state
        const $from = selection.$from
        if (!selection.empty || $from.parentOffset !== 0) return false
        if ($from.parent.type.name !== "variantBlock") return false
        const t = $from.parent.attrs.blockType as TextBlockType
        if (t === "list" || t === "heading" || t === "quote") {
          return chain().setBlockType("paragraph").run()
        }
        if (t === "paragraph" && $from.pos === 1 && $from.parent.content.size === 0 && this.options.onExitTop) {
          this.options.onExitTop()
          return true
        }
        return false
      },
      insertDivider: () => ({ state, tr, dispatch }) => {
        const { selection } = state
        const $from = selection.$from
        if ($from.depth < 1) return false
        const p = $from.before(1)
        const cur = state.doc.nodeAt(p)
        if (!cur) return false
        const hrType = state.schema.nodes.horizontalRule
        const blockType = state.schema.nodes.variantBlock
        if (!hrType || !blockType) return false
        if (dispatch) {
          const hr = hrType.create({ blockId: newId("b_") })
          const para = blockType.create(freshParagraphAttrs())
          const isEmptyParagraph = cur.type.name === "variantBlock" && cur.attrs.blockType === "paragraph" && cur.content.size === 0
          if (isEmptyParagraph) {
            tr.replaceWith(p, p + cur.nodeSize, [hr, para])
            tr.setSelection(TextSelection.create(tr.doc, p + hr.nodeSize + 1))
          } else {
            const after = p + cur.nodeSize
            tr.insert(after, [hr, para])
            tr.setSelection(TextSelection.create(tr.doc, after + hr.nodeSize + 1))
          }
          tr.scrollIntoView()
        }
        return true
      },
      setBlockType: (type, level = 2, ordered = false) => ({ state, tr, dispatch }) => {
        const p = blockPos(state)
        if (p === null) return false
        if (dispatch) {
          const a = state.doc.nodeAt(p)!.attrs as VariantBlockAttrs
          // `level` and `ordered` belonged to the old type; anything else stays with the block.
          const { level: _level, ordered: _ordered, ...rest } = a.blockAttrs ?? {}
          const blockAttrs = Object.keys(rest).length > 0 ? rest : null
          tr.setNodeMarkup(p, undefined, { ...a, blockType: type, level, ordered, blockAttrs, rev: a.rev + 1 })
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
      ArrowUp: () => {
        if (!this.options.onExitTop) return false
        const { state, view } = this.editor
        const { selection } = state
        if (!selection.empty) return false
        const { $from } = selection
        if ($from.depth < 1 || $from.index(0) !== 0) return false
        const atTopLine = $from.parentOffset === 0 || (typeof view.endOfTextblock === "function" && view.endOfTextblock("up"))
        if (!atTopLine) return false
        this.options.onExitTop()
        return true
      },
      // Avoid plain Alt+ArrowLeft/Right, which is word-by-word navigation on macOS.
      "Mod-Alt-ArrowRight": () => this.editor.commands.cycleVariant(1),
      "Mod-Alt-ArrowLeft": () => this.editor.commands.cycleVariant(-1)
    }
  },

  addNodeView() {
    return (props) => new VariantBlockView(props, this.options)
  },

  addProseMirrorPlugins() {
    return [blockIntegrityPlugin(), listMarkersPlugin(), listPastePlugin(), activeBlockPlugin()]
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
        if (!isBlock && node.type.name !== "horizontalRule" && node.type.name !== "keptBlock") return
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
            conflict: false,
            blockAttrs: null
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
      if (newState.storedMarks) tr.setStoredMarks(newState.storedMarks)
      return tr.setMeta(INTERNAL, true).setMeta("addToHistory", false)
    }
  })

/**
 * Flatten pasted `<ul>`/`<ol>` lists so each `<li>` becomes a line separated by `<br>`,
 * matching PocketPress's single-block list shape while preserving inline formatting.
 */
const flattenListHtml = (html: string): string => {
  if (!/<[uo]l[\s>]/i.test(html) || typeof DOMParser === "undefined") return html
  const doc = new DOMParser().parseFromString(html, "text/html")
  const lists = [...doc.body.querySelectorAll("ul, ol")].filter((el) => !el.parentElement?.closest("ul, ol"))
  if (lists.length === 0) return html

  const collectItems = (list: Element): Array<string> => {
    const out: Array<string> = []
    for (const child of [...list.children]) {
      if (child.tagName === "LI") {
        const clone = child.cloneNode(true) as HTMLElement
        const nested = [...clone.children].filter((c) => c.tagName === "UL" || c.tagName === "OL")
        for (const n of nested) n.remove()
        // Unwrap block wrappers like `<p>` inside `<li>` (common in Notion/Google Docs/Markdown).
        for (const p of [...clone.querySelectorAll("p, div")]) {
          const parent = p.parentNode
          if (!parent) continue
          while (p.firstChild) parent.insertBefore(p.firstChild, p)
          if (p.nextSibling) parent.insertBefore(doc.createElement("br"), p)
          p.remove()
        }
        const itemHtml = clone.innerHTML.trim()
        if (itemHtml) out.push(itemHtml)
        for (const n of nested) out.push(...collectItems(n))
      } else if (child.tagName === "UL" || child.tagName === "OL") {
        out.push(...collectItems(child))
      }
    }
    return out
  }

  for (const list of lists) {
    const items = collectItems(list)
    if (items.length === 0) continue
    const div = doc.createElement("div")
    div.setAttribute("data-pp-list", list.tagName === "OL" ? "ordered" : "bullet")
    div.innerHTML = items.join("<br>")
    list.parentNode?.replaceChild(div, list)
  }
  return doc.body.innerHTML
}

const listPastePlugin = () =>
  new Plugin({
    key: new PluginKey("listPaste"),
    props: {
      transformPastedHTML: flattenListHtml
    }
  })

/**
 * Adds `.pp-focused` to the block containing the caret while the editor has focus.
 * CSS `:focus-within` on `.pp-block` never matches ProseMirror's caret because `contenteditable`
 * lives on the parent `.ProseMirror` element, not each block.
 */
const activeBlockPlugin = () => {
  const key = new PluginKey<boolean>("activeBlock")
  return new Plugin<boolean>({
    key,
    state: {
      init: () => false,
      apply(tr, focused) {
        const meta = tr.getMeta(key)
        return typeof meta === "boolean" ? meta : focused
      }
    },
    props: {
      handleDOMEvents: {
        focus(view) {
          if (!key.getState(view.state)) view.dispatch(view.state.tr.setMeta(key, true))
          return false
        },
        blur(view) {
          if (key.getState(view.state)) view.dispatch(view.state.tr.setMeta(key, false))
          return false
        }
      },
      decorations(state) {
        if (!key.getState(state)) return null
        const $from = state.selection.$from
        if ($from.depth < 1) return null
        const pos = $from.before(1)
        const node = state.doc.nodeAt(pos)
        if (!node || node.type.name !== "variantBlock") return null
        return DecorationSet.create(state.doc, [Decoration.node(pos, pos + node.nodeSize, { class: "pp-focused" })])
      }
    }
  })
}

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

const contentTagOf = (a: VariantBlockAttrs): string =>
  a.blockType === "heading" ? `h${a.level}` : a.blockType === "quote" ? "blockquote" : "p"

class VariantBlockView implements NodeView {
  dom: HTMLElement
  contentDOM: HTMLElement
  private peek: HTMLElement
  private track: HTMLElement
  private meta: HTMLElement
  private node: PMNode
  private view: EditorView
  private getPos: () => number | undefined
  private detach: () => void
  private lastActive: string | null = null
  private lastMetaKey = ""
  private countPressed = false

  constructor(props: NodeViewRendererProps, private options: VariantBlockOptions) {
    this.node = props.node
    this.view = props.view
    this.getPos = props.getPos as () => number | undefined
    const a = this.node.attrs as VariantBlockAttrs

    this.dom = document.createElement("div")
    this.dom.className = "pp-block"
    this.peek = document.createElement("div")
    this.peek.className = "pp-peek"
    this.peek.contentEditable = "false"
    this.peek.setAttribute("aria-hidden", "true")
    this.track = document.createElement("div")
    this.track.className = "pp-track"
    this.contentDOM = document.createElement(contentTagOf(a))
    this.contentDOM.className = "pp-content"
    this.track.appendChild(this.contentDOM)
    this.meta = document.createElement("div")
    this.meta.className = "pp-meta"
    this.meta.contentEditable = "false"
    this.dom.append(this.peek, this.track, this.meta)
    this.meta.addEventListener("click", this.onMetaClick)
    this.contentDOM.addEventListener("mousedown", this.onCountPress)
    this.contentDOM.addEventListener("click", this.onCountClick)
    this.render()

    this.detach = attachSwipe(this.dom, this.track, {
      count: () => (this.node.attrs.variants as Array<Variant>).length,
      hasSelection: () => {
        const sel = this.view.state.selection
        const pos = this.getPos()
        if (sel.empty || pos === undefined) return false
        return sel.from < pos + this.node.nodeSize && sel.to > pos
      },
      peek: this.peek,
      onPreview: (dir) => this.renderPeek(dir),
      onCommit: (step) => this.cycle(step)
    })
  }

  private renderPeek(step: -1 | 0 | 1) {
    if (step === 0) {
      this.peek.replaceChildren()
      this.peek.classList.remove("is-visible")
      return
    }
    const a = this.node.attrs as VariantBlockAttrs
    if (a.variants.length < 2) return
    const i = Math.max(0, a.variants.findIndex((v) => v.id === a.activeId))
    const nextIdx = (i + step + a.variants.length) % a.variants.length
    const target = a.variants[nextIdx]!
    const label = SOURCE_LABEL(target, nextIdx)
    const text = plainText(target.content) || "Empty version"
    this.peek.innerHTML =
      `<span class="pp-peek-tag${target.source === "ai" ? " is-ai" : ""}">${escapeHtml(label)}</span>` +
      `<div class="pp-peek-text">${escapeHtml(text)}</div>`
    this.peek.classList.add("is-visible")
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

  /**
   * The count after the text is drawn by CSS, so a tap on it lands on the text: recognise it by
   * where it is. Only while the caret is elsewhere, so a tap after the last word of the block
   * being written still just puts the caret there.
   */
  private onCountPress = (e: MouseEvent) => {
    this.countPressed = false
    if (this.dom.classList.contains("pp-focused") || !this.dom.classList.contains("pp-has-variants")) return
    if (!this.dom.closest('[data-version-mark="count"]')) return
    const range = document.createRange()
    range.selectNodeContents(this.contentDOM)
    const last = [...range.getClientRects()].at(-1)
    if (!last) return
    const box = this.contentDOM.getBoundingClientRect()
    const beside = e.clientY >= last.top - 6 && e.clientY <= last.bottom + 6 && e.clientX > last.right + 4 && e.clientX <= last.right + 48
    // With no room on the last line, the count wraps to the start of the next.
    const wrapped = e.clientY > last.bottom && e.clientY <= box.bottom && e.clientX <= box.left + 48
    if (!beside && !wrapped) return
    // No caret, so no keyboard coming up under the sheet.
    e.preventDefault()
    this.countPressed = true
  }

  private onCountClick = () => {
    if (!this.countPressed) return
    this.countPressed = false
    const pos = this.getPos()
    if (pos !== undefined) this.options.onOpenVariants(pos)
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
    // For the count mark: CSS writes it after the last word (see editor.css).
    const shown = a.variants.findIndex((v) => v.id === a.activeId)
    if (n > 1) this.dom.style.setProperty("--pp-count", `"${Math.max(0, shown) + 1}/${n}"`)
    else this.dom.style.removeProperty("--pp-count")
    if (n <= 1 && !a.conflict) {
      if (this.lastMetaKey !== "") {
        this.lastMetaKey = ""
        this.meta.replaceChildren()
      }
      return
    }
    const i = Math.max(0, a.variants.findIndex((v) => v.id === a.activeId))
    const active = a.variants[i]!
    const metaKey = `${n}|${i}|${active.id}|${active.source}|${active.mode ?? ""}|${Boolean(active.stale)}|${a.conflict}|${a.variants.map((v) => v.source).join("")}`
    // Skip rebuilding DOM when only `rev` or text changed (every keystroke).
    if (metaKey === this.lastMetaKey) return
    this.lastMetaKey = metaKey

    const dots = a.variants
      .map((v, j) => `<span class="pp-dot${j === i ? " is-active" : ""}${v.source === "ai" ? " is-ai" : ""}"></span>`)
      .join("")
    // Two quiet parts: a thin pager in the left margin (always there, easy to ignore) and a small
    // pill tucked into the block's own bottom padding so it never covers the paragraph below.
    this.meta.innerHTML =
      `<button type="button" class="pp-pager${active.source === "ai" ? " is-ai" : ""}" data-action="open" aria-label="Show all variants">${dots}</button>` +
      `<span class="pp-pill${active.source === "ai" ? " is-ai" : ""}${active.stale ? " is-stale" : ""}">` +
      `<button type="button" class="pp-nav" data-action="prev" aria-label="Previous variant">‹</button>` +
      `<button type="button" class="pp-label" data-action="open" aria-label="Show all variants"><span class="pp-label-text">${a.conflict ? "Pick one · " : ""}${escapeHtml(SOURCE_LABEL(active, i))}${active.stale ? " · stale" : ""}</span></button>` +
      `<button type="button" class="pp-nav" data-action="next" aria-label="Next variant">›</button></span>`
  }

  update(node: PMNode) {
    if (node.type !== this.node.type) return false
    // Recreate the NodeView only when the underlying HTML element tag changes (e.g. p <-> h2 <-> blockquote).
    if (contentTagOf(node.attrs as VariantBlockAttrs) !== contentTagOf(this.node.attrs as VariantBlockAttrs)) return false
    this.node = node
    this.render()
    return true
  }

  stopEvent(e: Event) {
    const target = e.target as globalThis.Node
    return this.meta.contains(target) || this.peek.contains(target)
  }

  ignoreMutation(m: ViewMutationRecord) {
    if (m.type === "selection") return false
    return !this.contentDOM.contains(m.target)
  }

  destroy() {
    this.detach()
    this.meta.removeEventListener("click", this.onMetaClick)
    this.contentDOM.removeEventListener("mousedown", this.onCountPress)
    this.contentDOM.removeEventListener("click", this.onCountClick)
  }
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
