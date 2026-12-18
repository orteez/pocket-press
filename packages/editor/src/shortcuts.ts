import { Extension } from "@tiptap/core"
import { Plugin, PluginKey } from "@tiptap/pm/state"

/**
 * Typing conveniences, as one plugin on the text-input path:
 *
 * - `# ` / `## ` give a heading, `### ` a smaller one, `> ` a quote, `- ` or `* ` a bulleted list,
 *   `1. ` a numbered one, and `---` a divider, at the start of a plain paragraph
 * - inline `**bold**`, `*italic*`, and `` `code` ``
 * - curly quotes, `--` → —, `...` → …
 *
 * Tiptap's own input rules can't be used here: it dispatches the typed character first and
 * gives up if the document then differs, and the block-integrity plugin always bumps `rev`
 * in response, so no input rule would ever apply.
 */
const OPENERS = /[\s([{—–-]$/

/** Apply an inline paired delimiter (e.g. `**bold**`, `*italic*`, `` `code` ``) and clear the stored mark after. */
const applyInlineWrap = (
  view: import("@tiptap/pm/view").EditorView,
  from: number,
  to: number,
  markName: "bold" | "italic" | "code",
  matchStartInBlock: number,
  innerText: string
): boolean => {
  const { state } = view
  const markType = state.schema.marks[markName]
  if (!markType) return false
  const $from = state.doc.resolve(from)
  const blockStart = $from.start()
  const replaceFrom = blockStart + matchStartInBlock
  const keepMarks = $from.marks().filter((m) => m.type !== markType)
  const textNode = state.schema.text(innerText, [...keepMarks, markType.create()])
  const tr = state.tr.replaceWith(replaceFrom, to, textNode)
  // Explicitly set stored marks to the pre-wrap marks so typing after `**hi**` isn't still bold.
  tr.setStoredMarks(keepMarks)
  view.dispatch(tr)
  return true
}

export const TypingShortcuts = Extension.create({
  name: "typingShortcuts",

  addProseMirrorPlugins() {
    const editor = this.editor
    return [
      new Plugin({
        key: new PluginKey("typingShortcuts"),
        props: {
          handleTextInput(view, from, to, text) {
            if (view.composing || text.length !== 1) return false
            const { state } = view
            const $from = state.doc.resolve(from)
            const block = $from.parent
            if (block.type.name !== "variantBlock") return false
            const inCode = $from.marks().some((m) => m.type.name === "code")
            if (inCode) return false
            const before = block.textBetween(0, $from.parentOffset, undefined, "\ufffc")

            if (text === " " && from === to && block.attrs.blockType === "paragraph") {
              const heading = /^(#{1,3})$/.exec(before)
              const quote = before === ">"
              const bullet = before === "-" || before === "*"
              const numbered = /^\d{1,3}[.)]$/.test(before)
              if (bullet || numbered) {
                editor.chain().deleteRange({ from: $from.start(), to: from }).setBlockType("list", 2, numbered).run()
                return true
              }
              if (heading || quote) {
                // `#` is a big heading in markdown, but a post's title is its own field: `#` and
                // `##` both give the section heading, `###` the smaller one.
                const chain = editor.chain().deleteRange({ from: $from.start(), to: from })
                if (heading) chain.setBlockType("heading", heading[1]!.length >= 3 ? 3 : 2).run()
                else chain.setBlockType("quote").run()
                return true
              }
            }

            // `---` on an otherwise empty paragraph becomes a divider (`--` became `—` on the 2nd hyphen).
            if (text === "-" && from === to && block.attrs.blockType === "paragraph" && before === "—" && from === $from.end()) {
              editor.chain().deleteRange({ from: $from.start(), to: from }).insertDivider().run()
              return true
            }

            // Inline Markdown: `**bold**`, `*italic*`, `` `code` ``.
            if (from === to && text === "*") {
              // Closing `**bold**`: `before` ends with `**non-empty*` (not starting/ending with space or line break).
              const bold = /(?:^|[^*])(\*\*([^\s*\ufffc](?:[^*\ufffc]*[^\s*\ufffc])?)\*)$/.exec(before)
              if (bold) {
                const full = bold[1]!
                const inner = bold[2]!
                return applyInlineWrap(view, from, to, "bold", before.length - full.length, inner)
              }
              // Closing `*italic*`: single `*` opener (not `**`), non-empty inner without leading/trailing space.
              const italic = /(?:^|[^*])(\*([^\s*\ufffc](?:[^*\ufffc]*[^\s*\ufffc])?))$/.exec(before)
              if (italic) {
                const full = italic[1]!
                const inner = italic[2]!
                return applyInlineWrap(view, from, to, "italic", before.length - full.length, inner)
              }
            }
            if (from === to && text === "`") {
              const code = /(`([^`\ufffc]+))$/.exec(before)
              if (code && code[2]!.trim().length > 0) {
                const full = code[1]!
                const inner = code[2]!
                return applyInlineWrap(view, from, to, "code", before.length - full.length, inner)
              }
            }

            const replace = (insert: string, start: number) => {
              view.dispatch(state.tr.insertText(insert, start, to))
              return true
            }
            switch (text) {
              case "\"": return replace(from === $from.start() || OPENERS.test(before) ? "“" : "”", from)
              case "'": return replace(from === $from.start() || OPENERS.test(before) ? "‘" : "’", from)
              case ".": return before.endsWith("..") && from === to ? replace("…", from - 2) : false
              case "-": return before.endsWith("-") && !before.endsWith("--") && from === to ? replace("—", from - 1) : false
              default: return false
            }
          }
        }
      })
    ]
  }
})
