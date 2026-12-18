import { describe, expect, it } from "vitest"
import { diffWords } from "../src/wordDiff.ts"

describe("diffWords", () => {
  it("returns unchanged text when identical", () => {
    expect(diffWords("hello world", "hello world")).toEqual([{ kind: "same", text: "hello world" }])
    expect(diffWords("", "")).toEqual([])
  })

  it("marks added, removed, and unchanged words cleanly", () => {
    const chunks = diffWords("I treat mornings as a race.", "I treat mornings as a quiet ritual.")
    expect(chunks).toEqual([
      { kind: "same", text: "I treat mornings as a " },
      { kind: "del", text: "race." },
      { kind: "add", text: "quiet ritual." }
    ])
  })

  it("handles empty base or empty other", () => {
    expect(diffWords("", "fresh text")).toEqual([{ kind: "add", text: "fresh text" }])
    expect(diffWords("old text", "")).toEqual([{ kind: "del", text: "old text" }])
  })
})
