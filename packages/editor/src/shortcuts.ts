import { Extension } from "@tiptap/core"
import { Plugin, PluginKey } from "@tiptap/pm/state"

/**
 * Typing conveniences, as one plugin on the text-input path:
 *
 * - `# ` / `## ` give a heading, `### ` a smaller one, `> ` a quote, `- ` or `* ` a bulleted list and
 *   `1. ` a numbered one, at the start of a plain paragraph
 * - curly quotes, `--` → —, `...` → …
 *
 * Tiptap's own input rules can't be used here: it dispatches the typed character first and
 * gives up if the document then differs, and the block-integrity plugin always bumps `rev`
 * in response, so no input rule would ever apply.
 */
const OPENERS = /[\s([{—–-]$/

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
            if ($from.marks().some((m) => m.type.name === "code")) return false
            const before = block.textBetween(0, $from.parentOffset, undefined, "￼")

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
