import { variantNodeToBlock } from "@pocketpress/editor"
import { activeVariant, MAX_VARIANTS, plainText, type AiMode, type Block, type TextRun } from "@pocketpress/schema"
import type { Editor } from "@tiptap/core"
import { tap } from "./haptics.ts"
import { findBlockPos } from "./VariantSheet.tsx"

/** The version that already says this, or none. */
export const versionSaying = (block: Block, text: string) => block.variants.find((v) => plainText(v.content) === text)

/**
 * Put text from the AI beside the writer's as a version, and switch to it only for "use". The text
 * in use is never written over. "full": the block holds all it can, and the writer has to pick what
 * goes. Nothing is dropped for the AI's sake, not even an older AI version, which the writer may
 * have made their own.
 */
export const keepAiVersion = (editor: Editor, blockId: string, version: {
  /** Built from the text in use at this moment, which it is given. */
  content: (current: ReadonlyArray<TextRun>) => Array<TextRun>
  mode: AiMode
  /** Written for text that has changed since. */
  stale: (currentText: string) => boolean
}, use: boolean): "done" | "full" | "gone" => {
  const pos = findBlockPos(editor, blockId)
  if (pos === null) return "gone"
  const now = variantNodeToBlock(editor.state.doc.nodeAt(pos)!)
  const current = activeVariant(now).content
  const content = version.content(current)
  const existing = versionSaying(now, plainText(content))
  if (existing) {
    if (use) editor.commands.setActiveVariant(existing.id, pos)
    return "done"
  }
  if (now.variants.length >= MAX_VARIANTS) return "full"
  editor.commands.addVariant({ content, source: "ai", mode: version.mode, stale: version.stale(plainText(current)), activate: use }, pos)
  tap()
  return "done"
}
