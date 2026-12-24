import { describe, expect, it } from "vitest"
import { diffWords, isLightEdit } from "../src/wordDiff.ts"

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

describe("isLightEdit", () => {
  const text = "I used to treat mornings as a race. Coffee, inbox, calendar, out the door."

  it("a fixed word or an added sentence is still the same text, so its changes are marked", () => {
    expect(isLightEdit(text, text.replace("race.", "sprint."))).toBe(true)
    expect(isLightEdit(text, `${text} I never chose that.`)).toBe(true)
  })

  it("a rewrite is read as it is, without marks", () => {
    expect(isLightEdit(text, "Mornings used to be a race I never chose to run.")).toBe(false)
    expect(isLightEdit(text, "For years my mornings were a sprint: coffee, inbox, calendar, gone.")).toBe(false)
    expect(isLightEdit("", "Fresh text")).toBe(false)
  })

  it("marks changes from 60% of the words shared, not below", () => {
    expect(isLightEdit("one two three four five", "one two three six seven")).toBe(true)
    expect(isLightEdit("one two three four five", "one two six seven eight")).toBe(false)
  })
})
