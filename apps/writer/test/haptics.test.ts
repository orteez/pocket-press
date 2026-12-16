// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const load = async () => {
  vi.resetModules()
  return await import("../src/haptics.ts")
}
const setNav = (props: Record<string, unknown>) => {
  for (const [k, v] of Object.entries(props)) Object.defineProperty(navigator, k, { value: v, configurable: true })
}
const IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1"

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  document.body.innerHTML = ""
  setNav({ vibrate: undefined, userAgent: "Mozilla/5.0 (X11; Linux x86_64)", platform: "Linux", maxTouchPoints: 0 })
})
afterEach(() => { vi.useRealTimers() })

describe("haptics", () => {
  it("vibrates where the Vibration API exists", async () => {
    const vibrate = vi.fn()
    setNav({ vibrate })
    const h = await load()
    h.tick()
    vi.advanceTimersByTime(100)
    h.success()
    expect(vibrate).toHaveBeenNthCalledWith(1, 6)
    expect(vibrate).toHaveBeenNthCalledWith(2, [10, 50, 16])
    expect(document.querySelector("[data-haptic]")).toBeNull()
  })

  it("toggles a hidden switch on iOS, lazily, synchronously for the first pulse", async () => {
    setNav({ userAgent: IOS })
    const h = await load()
    expect(document.querySelector("[data-haptic]")).toBeNull()
    h.tap()
    const input = document.querySelector<HTMLInputElement>("[data-haptic] input")!
    expect(input.hasAttribute("switch")).toBe(true)
    expect(input.checked).toBe(true)
    expect(input.tabIndex).toBe(-1)
    vi.advanceTimersByTime(100)
    h.success()
    expect(input.checked).toBe(false) // first pulse of success, synchronous
    vi.advanceTimersByTime(100)
    expect(input.checked).toBe(true) // second pulse
    expect(document.querySelectorAll("[data-haptic]")).toHaveLength(1)
  })

  it("is silent when unsupported, switched off, or under reduced motion", async () => {
    let h = await load()
    expect(() => { h.tick(); h.tap(); h.success(); h.warn() }).not.toThrow()
    expect(document.querySelector("[data-haptic]")).toBeNull()

    const vibrate = vi.fn()
    setNav({ vibrate })
    h = await load()
    h.setHapticsEnabled(false)
    h.tick()
    expect(vibrate).not.toHaveBeenCalled()
    h.setHapticsEnabled(true)
    vi.stubGlobal("matchMedia", () => ({ matches: true }))
    vi.advanceTimersByTime(100)
    h.tick()
    expect(vibrate).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it("never throws when the platform does", async () => {
    setNav({ vibrate: () => { throw new Error("denied") } })
    const h = await load()
    expect(() => h.tick()).not.toThrow()
  })

  it("coalesces bursts", async () => {
    const vibrate = vi.fn()
    setNav({ vibrate })
    const h = await load()
    h.tick(); h.tap()
    expect(vibrate).toHaveBeenCalledTimes(1)
  })
})
