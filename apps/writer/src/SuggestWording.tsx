import { docToBlocks, variantNodeToBlock } from "@pocketpress/editor"
import { activeVariant, MAX_AI_ASK, MAX_VARIANTS, plainText, type Suggestion } from "@pocketpress/schema"
import type { Editor } from "@tiptap/core"
import { useEditorState } from "@tiptap/react"
import { useState } from "react"
import { AiLeft, useAiRequest } from "./aiRequest.tsx"
import { api } from "./api.ts"
import { carryFormatting, formattedWords } from "./carryFormatting.ts"
import { readableBlocks } from "./EditorsRead.tsx"
import { tap } from "./haptics.ts"
import { Changes, findBlockPos, VariantSheet } from "./VariantSheet.tsx"

/**
 * Wording suggestions for one block. They live in this sheet and go when it closes; only one the
 * writer keeps becomes a version, beside their text. The text in use changes only with "Use".
 */
export const SuggestWording = ({ editor, postId, title, blockId, onDone }: {
  editor: Editor
  postId: string
  title: string
  blockId: string
  onDone: () => void
}) => {
  const [ask, setAsk] = useState("")
  /** The suggestions, and the text they were written for. */
  const [answer, setAnswer] = useState<{ for: string; suggestions: ReadonlyArray<Suggestion> } | null>(null)
  const [showDiff, setShowDiff] = useState(false)
  /** The block is full: what to add once the writer has dropped a version. */
  const [waiting, setWaiting] = useState<{ suggestion: Suggestion; use: boolean } | null>(null)
  // Another device can change the block while this is open: follow it.
  const block = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      const pos = findBlockPos(e, blockId)
      const node = pos === null ? null : e.state.doc.nodeAt(pos)
      return node ? variantNodeToBlock(node) : null
    }
  })
  const runs = block ? activeVariant(block).content : []
  const text = plainText(runs)

  const ai = useAiRequest("Looking for other ways to say this… It can take up to a minute.", async (signal) => {
    const blocks = readableBlocks(docToBlocks(editor.state.doc))
    const sent = blocks.find((b) => b.id === blockId)?.text ?? ""
    const { suggestions, remaining } = await api.aiSuggest({
      postId, title, blockId, blocks,
      keep: formattedWords(runs).slice(0, 100),
      ...(ask.trim() ? { ask: ask.trim() } : {})
    }, signal)
    return { remaining, show: () => setAnswer({ for: sent, suggestions }) }
  })

  if (!block) return <p className="sheet-empty">This block was deleted.</p>
  if (ai.screen) return ai.screen

  // The text decides, not `rev`: that also goes up when a version is added, so keeping one
  // suggestion would make the others look out of date.
  const stale = answer !== null && answer.for !== text

  /** The version a suggestion became, or one that already said the same. */
  const versionOf = (s: Suggestion) => block.variants.find((v) => plainText(v.content) === s.text)

  const add = (suggestion: Suggestion, use: boolean) => {
    const pos = findBlockPos(editor, blockId)
    if (pos === null) return
    const now = variantNodeToBlock(editor.state.doc.nodeAt(pos)!)
    const existing = versionOf(suggestion)
    if (existing) {
      if (use) editor.commands.setActiveVariant(existing.id, pos)
      return use ? onDone() : undefined
    }
    // Full: the writer picks what goes. Nothing is dropped for the AI's sake, not even an older AI
    // version, which the writer may have made their own.
    if (now.variants.length >= MAX_VARIANTS) return setWaiting({ suggestion, use })
    const current = activeVariant(now).content
    editor.commands.addVariant({
      content: carryFormatting(current, suggestion.text).content,
      source: "ai",
      mode: "rephrase",
      stale: plainText(current) !== answer?.for,
      activate: use
    }, pos)
    tap()
    setWaiting(null)
    if (use) onDone()
  }

  if (waiting) {
    return (
      <>
        <VariantSheet editor={editor} blockId={blockId} limit onRoom={() => add(waiting.suggestion, waiting.use)} onDone={onDone} />
        <button type="button" className="link-btn" onClick={() => setWaiting(null)}>Back to the suggestions</button>
      </>
    )
  }

  return (
    <div className="variant-sheet">
      {ai.problem && <p className="form-error" role="alert">{ai.problem.message}</p>}
      {answer === null ? (
        <p className="sheet-note">Up to three other ways to say this. Yours stays as it is unless you choose one.</p>
      ) : answer.suggestions.length === 0 ? (
        <p className="sheet-note" role="status">No suggestions: the AI would leave this as it is.</p>
      ) : (
        <>
          {stale && <p className="sheet-note" role="status">You've edited this since. These were written for the earlier text.</p>}
          <div className="variant-sheet-bar">
            <span className="variant-sheet-hint">What you don't keep goes when you close this</span>
            <button type="button" className="variant-diff-toggle" aria-pressed={showDiff} onClick={() => setShowDiff((d) => !d)}>
              {showDiff ? "Hide changes" : "Show changes"}
            </button>
          </div>
          <ul>
            {answer.suggestions.map((s) => {
              const { lost } = carryFormatting(runs, s.text)
              const items = s.text.split("\n").length
              const had = text.split("\n").length
              return (
                <li key={s.text}>
                  <div className="variant-pick">
                    <span className="read-note-kind">{s.what}</span>
                    <span className="variant-text">{showDiff ? <Changes from={text} to={s.text} /> : s.text}</span>
                    {block.type === "list" && items !== had && <span className="field-hint">Items: {items} instead of {had}.</span>}
                    {lost.length > 0 && <span className="field-hint">Loses the link, formatting or choices on {lost.map((w) => `“${w}”`).join(", ")}.</span>}
                    <div className="variant-head">
                      <button type="button" className="variant-diff-toggle" aria-pressed={versionOf(s) !== undefined} disabled={versionOf(s) !== undefined} onClick={() => add(s, false)}>{versionOf(s) ? "Kept" : "Keep"}</button>
                      <button type="button" className="variant-diff-toggle" onClick={() => add(s, true)}>Use</button>
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
        </>
      )}
      {(!ai.problem || ai.problem.retry) && (
        <form className="add-row" onSubmit={(e) => { e.preventDefault(); ai.start(readableBlocks(docToBlocks(editor.state.doc)), title) }}>
          <input value={ask} onChange={(e) => setAsk(e.target.value)} maxLength={MAX_AI_ASK} placeholder="Less formal, keep the ending…" aria-label="What you want, in a few words (optional)" enterKeyHint="go" />
          <button type="submit" disabled={ai.left === 0}>{ai.problem ? "Try again" : answer ? "Again" : "Suggest"}</button>
        </form>
      )}
      <AiLeft left={ai.left} />
    </div>
  )
}
