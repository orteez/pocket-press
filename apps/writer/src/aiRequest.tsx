import { MAX_AI_CHARS, type AiAccount, type ReadBlock } from "@pocketpress/schema"
import { useEffect, useRef, useState, type ReactNode } from "react"
import { AiProblem, api } from "./api.ts"

type Step =
  | { at: "idle" }
  | { at: "asking" }
  | { at: "waiting" }
  | { at: "failed"; message: string; retry: boolean }

/**
 * What every request to the AI has in common, whatever it's for: permission first, one at a time,
 * a way to cancel, the problem in words, and how many are left. `ask` makes the request and says
 * how to show its answer; nothing is shown for a request that was cancelled.
 */
export const useAiRequest = (waiting: string, ask: (signal: AbortSignal) => Promise<{ remaining: number; show: () => void }>) => {
  const [account, setAccount] = useState<AiAccount | null>(null)
  const [step, setStep] = useState<Step>({ at: "idle" })
  const running = useRef<AbortController | null>(null)

  useEffect(() => {
    let live = true
    api.aiAccount().then((a) => live && setAccount(a), () => {})
    return () => {
      live = false
      // Closing the sheet stops the request all the way to the provider.
      running.current?.abort()
    }
  }, [])

  const run = async () => {
    const controller = new AbortController()
    running.current = controller
    setStep({ at: "waiting" })
    try {
      const { remaining, show } = await ask(controller.signal)
      if (controller.signal.aborted) return
      show()
      setAccount((a) => a && { ...a, remaining })
      setStep({ at: "idle" })
    } catch (error) {
      if (controller.signal.aborted) return
      if (error instanceof AiProblem && error.needsPermission) return setStep({ at: "asking" })
      setStep(error instanceof AiProblem
        ? { at: "failed", message: error.message, retry: error.retry }
        : { at: "failed", message: "Couldn't reach the AI. Check your connection and try again.", retry: true })
    }
  }

  /** Ask, once the text is known to fit and the writer has said yes. */
  const start = (blocks: ReadonlyArray<ReadBlock>, title: string) => {
    const chars = blocks.reduce((n, b) => n + b.text.length, title.length)
    if (chars > MAX_AI_CHARS) return setStep({ at: "failed", retry: false, message: `This post is too long for the AI to read in one go (the most is ${MAX_AI_CHARS.toLocaleString("en-US")} characters).` })
    if (blocks.length === 0) return setStep({ at: "failed", retry: false, message: "Write something first." })
    // Before the server has said whether permission was given, its refusal asks for it.
    if (account && !account.allowed) return setStep({ at: "asking" })
    void run()
  }

  const allow = async () => {
    try {
      await api.aiAllow()
    } catch {
      return setStep({ at: "failed", retry: false, message: "Couldn't save that just now. Check your connection and try again." })
    }
    setAccount((a) => a && { ...a, allowed: true })
    void run()
  }

  const stop = () => {
    running.current?.abort()
    setStep({ at: "idle" })
  }

  /** Shown instead of everything else: the question about permission, or the wait. */
  const screen: ReactNode = step.at === "asking" ? (
    <div className="editors-read">
      <p className="sheet-note">
        AI help sends this post's title and text to Anthropic, the company that makes the Claude AI. Anthropic keeps what it
        receives for up to 30 days (longer if it's flagged for breaking their rules) and doesn't train its models on it.
        Nothing is sent until you allow it. <a href="/privacy" target="_blank" rel="noreferrer">Privacy</a>
      </p>
      <div className="confirm-actions">
        <button type="button" className="primary-btn" onClick={() => void allow()}>Allow and continue</button>
        <button type="button" className="link-btn" onClick={() => setStep({ at: "idle" })}>Not now</button>
      </div>
    </div>
  ) : step.at === "waiting" ? (
    <div className="confirm-actions">
      <p className="sheet-note" role="status">{waiting}</p>
      <button type="button" className="link-btn" onClick={stop}>Cancel</button>
    </div>
  ) : null

  return { screen, start, problem: step.at === "failed" ? step : null, left: account?.remaining ?? null }
}

export const AiLeft = ({ left }: { left: number | null }) =>
  left === null ? null : <p className="account-note">{left === 1 ? "1 AI request left this month." : `${left} AI requests left this month.`}</p>
