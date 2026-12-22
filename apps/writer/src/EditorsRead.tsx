import type { Block, ReadBlock, ReadNote, ReadNoteKind } from "@pocketpress/schema"
import { useEffect, useState } from "react"
import { AiLeft, useAiRequest } from "./aiRequest.tsx"
import { api } from "./api.ts"
import { notesKey } from "./local/notes.ts"
import { lsGet, lsSet } from "./safeStorage.ts"

/**
 * Editor's read: notes about the post, never changes to it. The notes are kept on this device only,
 * and each one goes once the words it quotes are gone.
 */

/** Each block as it reads right now: the version in use, list items on their own lines. */
export const readableBlocks = (blocks: ReadonlyArray<Block>): Array<ReadBlock> =>
  blocks.flatMap((b) => {
    const text = (b.variants.find((v) => v.id === b.activeId)?.content ?? []).map((r) => r.text).join("")
    return text.trim() ? [{ id: b.id, type: b.type, text }] : []
  })

/** The notes whose words are still in their block. */
export const stillTrue = (notes: ReadonlyArray<ReadNote>, blocks: ReadonlyArray<ReadBlock>) => {
  const text = new Map(blocks.map((b) => [b.id, b.text]))
  return notes.filter((n) => text.get(n.blockId)?.includes(n.quote))
}

const loadNotes = (key: string): Array<ReadNote> | null => {
  try {
    const saved = JSON.parse(lsGet(key) ?? "null") as unknown
    return Array.isArray(saved) ? (saved as Array<ReadNote>) : null
  } catch {
    return null
  }
}

const KIND: Record<ReadNoteKind, string> = {
  question: "Question", lost: "Lost me", strongest: "Strongest line", repeats: "Repeats", check: "Check this"
}

export const EditorsRead = ({ email, postId, title, blocks, onShow }: {
  email: string
  postId: string
  title: string
  /** The post as it is on screen. */
  blocks: ReadonlyArray<Block>
  /** Close the sheet and bring this block into view. */
  onShow: (blockId: string) => void
}) => {
  const key = notesKey(email, postId)
  const readable = readableBlocks(blocks)
  /** null: never read. An empty list: read, and nothing to flag (or every note dealt with). */
  const [notes, setNotes] = useState(() => {
    const saved = loadNotes(key)
    return saved === null ? null : stillTrue(saved, readable)
  })
  const [fresh, setFresh] = useState(false)
  const keep = (next: Array<ReadNote>) => {
    setNotes(next)
    lsSet(key, JSON.stringify(next))
  }

  // A note whose words have gone is gone for good.
  const current = notes === null ? null : stillTrue(notes, readable)
  useEffect(() => {
    if (current !== null && notes !== null && current.length !== notes.length) keep(current)
  })

  const ai = useAiRequest("Reading your post… This can take a minute or two.", async (signal) => {
    const answer = await api.aiRead({ postId, title, blocks: readable }, signal)
    return {
      remaining: answer.remaining,
      show: () => {
        keep([...answer.notes])
        setFresh(true)
      }
    }
  })
  if (ai.screen) return ai.screen

  return (
    <div className="editors-read">
      {ai.problem && <p className="form-error" role="alert">{ai.problem.message}</p>}
      {current === null ? (
        <p className="sheet-note">Notes from a first reader: questions, strong lines, places to check. It doesn't rewrite anything.</p>
      ) : current.length === 0 ? (
        <p className="sheet-note" role="status">{fresh ? "Nothing to flag." : "No notes left."}</p>
      ) : (
        <ul className="read-notes">
          {current.map((n) => (
            <li key={`${n.blockId}|${n.kind}|${n.quote}|${n.note}`} className="read-note">
              <button type="button" className="read-note-body" onClick={() => onShow(n.blockId)}>
                <span className="read-note-kind">{KIND[n.kind]}</span>
                <span className="read-note-quote">“{n.quote}”</span>
                <span>{n.note}</span>
              </button>
              <button type="button" className="link-btn" aria-label={`Dismiss note: ${n.note}`} onClick={() => keep(current.filter((x) => x !== n))}>Dismiss</button>
            </li>
          ))}
        </ul>
      )}
      {(!ai.problem || ai.problem.retry) && (
        <button type="button" className="primary-btn" disabled={ai.left === 0} onClick={() => ai.start(readable, title)}>
          {ai.problem ? "Try again" : current === null ? "Read this post" : "Read again"}
        </button>
      )}
      <AiLeft left={ai.left} />
    </div>
  )
}
