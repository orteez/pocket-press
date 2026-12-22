import { MAX_AI_CHARS, type AiAccount, type Block, type ReadBlock, type ReadNote, type ReadNoteKind } from "@pocketpress/schema"
import { useEffect, useRef, useState } from "react"
import { AiProblem, api } from "./api.ts"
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

type Step =
  | { at: "idle" }
  | { at: "asking" }
  | { at: "reading" }
  | { at: "failed"; message: string; retry: boolean }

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
  const [account, setAccount] = useState<AiAccount | null>(null)
  const [step, setStep] = useState<Step>({ at: "idle" })
  const running = useRef<AbortController | null>(null)

  const keep = (next: Array<ReadNote>) => {
    setNotes(next)
    lsSet(key, JSON.stringify(next))
  }

  // A note whose words have gone is gone for good.
  const current = notes === null ? null : stillTrue(notes, readable)
  useEffect(() => {
    if (current !== null && notes !== null && current.length !== notes.length) keep(current)
  })

  useEffect(() => {
    let live = true
    api.aiAccount().then((a) => live && setAccount(a), () => {})
    return () => {
      live = false
      // Closing the sheet stops the request all the way to the provider.
      running.current?.abort()
    }
  }, [])

  const read = async () => {
    const controller = new AbortController()
    running.current = controller
    setStep({ at: "reading" })
    try {
      const answer = await api.aiRead({ postId, title, blocks: readable }, controller.signal)
      if (controller.signal.aborted) return
      keep([...answer.notes])
      setFresh(true)
      setAccount((a) => a && { ...a, remaining: answer.remaining })
      setStep({ at: "idle" })
    } catch (error) {
      if (controller.signal.aborted) return
      if (error instanceof AiProblem && error.needsPermission) return setStep({ at: "asking" })
      setStep(error instanceof AiProblem
        ? { at: "failed", message: error.message, retry: error.retry }
        : { at: "failed", message: "Couldn't reach the AI. Check your connection and try again.", retry: true })
    }
  }

  const start = () => {
    const chars = readable.reduce((n, b) => n + b.text.length, title.length)
    if (chars > MAX_AI_CHARS) return setStep({ at: "failed", retry: false, message: `This post is too long to read in one go (the most is ${MAX_AI_CHARS.toLocaleString("en-US")} characters).` })
    if (readable.length === 0) return setStep({ at: "failed", retry: false, message: "Write something first." })
    // Before the server has said whether permission was given, its refusal asks for it.
    if (account && !account.allowed) return setStep({ at: "asking" })
    void read()
  }

  const allow = async () => {
    try {
      await api.aiAllow()
    } catch {
      return setStep({ at: "failed", retry: false, message: "Couldn't save that just now. Check your connection and try again." })
    }
    setAccount((a) => a && { ...a, allowed: true })
    void read()
  }

  const stop = () => {
    running.current?.abort()
    setStep({ at: "idle" })
  }

  if (step.at === "asking") {
    return (
      <div className="editors-read">
        <p className="sheet-note">
          Editor's read sends this post's title and text to Anthropic, the company that makes the Claude AI. Anthropic keeps what it
          receives for up to 30 days (longer if it's flagged for breaking their rules) and doesn't train its models on it.
          Nothing is sent until you allow it. <a href="/privacy" target="_blank" rel="noreferrer">Privacy</a>
        </p>
        <div className="confirm-actions">
          <button type="button" className="primary-btn" onClick={() => void allow()}>Allow and read</button>
          <button type="button" className="link-btn" onClick={() => setStep({ at: "idle" })}>Not now</button>
        </div>
      </div>
    )
  }

  if (step.at === "reading") {
    return (
      <div className="editors-read">
        <p className="sheet-note" role="status">Reading your post… This can take a minute or two.</p>
        <div className="confirm-actions">
          <button type="button" className="link-btn" onClick={stop}>Cancel</button>
        </div>
      </div>
    )
  }

  const left = account === null ? null : account.remaining === 1 ? "1 read left this month." : `${account.remaining} reads left this month.`
  return (
    <div className="editors-read">
      {step.at === "failed" && <p className="form-error" role="alert">{step.message}</p>}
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
      {(step.at !== "failed" || step.retry) && (
        <button type="button" className="primary-btn" disabled={account?.remaining === 0} onClick={start}>
          {step.at === "failed" ? "Try again" : current === null ? "Read this post" : "Read again"}
        </button>
      )}
      {left && <p className="account-note">{left}</p>}
    </div>
  )
}
