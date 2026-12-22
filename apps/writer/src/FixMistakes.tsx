import { variantNodeToBlock } from "@pocketpress/editor"
import { activeVariant, plainText, type Fix } from "@pocketpress/schema"
import type { Editor } from "@tiptap/core"
import { useEditorState } from "@tiptap/react"
import { useState, type ReactNode } from "react"
import { AiLeft, useAiRequest } from "./aiRequest.tsx"
import { versionSaying, keepAiVersion } from "./aiVersion.ts"
import { api } from "./api.ts"
import { applyFixes, protectedRanges } from "./applyFixes.ts"
import { Changes, findBlockPos, VariantSheet } from "./VariantSheet.tsx"

/**
 * Spelling, grammar and punctuation for one block. The fixes wait in this sheet; "Keep" adds the
 * corrected text as a version beside the writer's, and only "Use" switches to it.
 */
export const FixMistakes = ({ editor, postId, blockId, onDone }: {
  editor: Editor
  postId: string
  blockId: string
  onDone: () => void
}) => {
  /** The fixes, and the text they were written for. */
  const [answer, setAnswer] = useState<{ for: string; fixes: ReadonlyArray<Fix> } | null>(null)
  /** The block is full: what to do once the writer has dropped a version. */
  const [waiting, setWaiting] = useState<{ use: boolean } | null>(null)
  // Another device can change the block while this is open: follow it.
  const block = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      const pos = findBlockPos(e, blockId)
      const node = pos === null ? null : e.state.doc.nodeAt(pos)
      return node ? variantNodeToBlock(node) : null
    }
  })

  const ai = useAiRequest("Checking spelling, grammar and punctuation…", async (signal) => {
    const pos = findBlockPos(editor, blockId)
    const node = pos === null ? null : editor.state.doc.nodeAt(pos)
    const runs = node ? activeVariant(variantNodeToBlock(node)).content : []
    const text = plainText(runs)
    const { fixes, remaining } = await api.aiFix({ postId, blockId, text, protect: protectedRanges(runs).slice(0, 200) }, signal)
    return { remaining, show: () => setAnswer({ for: text, fixes }) }
  })

  if (!block) return <p className="sheet-empty">This block was deleted.</p>
  if (ai.screen) return ai.screen

  const runs = activeVariant(block).content
  const text = plainText(runs)
  const stale = answer !== null && answer.for !== text
  // Fitted to the text as it is now, so what was typed since is never left behind.
  const { content, placed } = applyFixes(runs, answer?.fixes ?? [])
  const fixedText = plainText(content)
  const kept = placed.length > 0 && versionSaying(block, fixedText) !== undefined

  const add = (use: boolean) => {
    const done = keepAiVersion(editor, blockId, {
      content: (current) => applyFixes(current, answer?.fixes ?? []).content,
      mode: "grammar",
      stale: (now) => now !== answer?.for
    }, use)
    if (done === "full") return setWaiting({ use })
    setWaiting(null)
    if (use) onDone()
  }

  if (waiting) {
    return (
      <>
        <VariantSheet editor={editor} blockId={blockId} limit onRoom={() => add(waiting.use)} onDone={onDone} />
        <button type="button" className="link-btn" onClick={() => setWaiting(null)}>Back to the fixes</button>
      </>
    )
  }

  /** The whole text, with each fix marked where it is. */
  const marked: Array<ReactNode> = []
  let at = 0
  for (const p of placed) {
    marked.push(text.slice(at, p.from), <Changes key={p.from} from={text.slice(p.from, p.to)} to={p.words} />)
    at = p.to
  }
  marked.push(text.slice(at))

  return (
    <div className="variant-sheet">
      {ai.problem && <p className="form-error" role="alert">{ai.problem.message}</p>}
      {answer === null ? (
        <p className="sheet-note">Spelling, grammar and punctuation only. Your text stays as it is unless you choose the fixed one.</p>
      ) : answer.fixes.length === 0 ? (
        <p className="sheet-note" role="status">No mistakes found.</p>
      ) : placed.length === 0 ? (
        <p className="sheet-note" role="status">{stale ? "You've edited this since, and none of the fixes fit any more." : "None of the fixes can be made without losing formatting."}</p>
      ) : (
        <>
          {stale && <p className="sheet-note" role="status">You've edited this since. These are the fixes that still fit.</p>}
          <ul>
            <li>
              <div className="variant-pick">
                <span className="variant-text">{marked}</span>
                {placed.map((p) => (
                  <span key={p.from} className="field-hint">{p.fix.why}: “{text.slice(p.from, p.to)}” → “{p.words}”</span>
                ))}
                <div className="variant-head">
                  <button type="button" className="variant-diff-toggle" aria-pressed={kept} disabled={kept} onClick={() => add(false)}>{kept ? "Kept" : "Keep"}</button>
                  <button type="button" className="variant-diff-toggle" onClick={() => add(true)}>Use</button>
                </div>
              </div>
            </li>
          </ul>
        </>
      )}
      {(!ai.problem || ai.problem.retry) && (
        <button type="button" className="primary-btn" disabled={ai.left === 0}
          onClick={() => ai.start(text.trim() ? [{ id: blockId, type: block.type, text }] : [], "")}>
          {ai.problem ? "Try again" : answer ? "Check again" : "Check for mistakes"}
        </button>
      )}
      <AiLeft left={ai.left} />
    </div>
  )
}
