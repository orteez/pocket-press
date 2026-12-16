import type { Page } from "@playwright/test"

/**
 * Layout stability helpers. `trackShifts` must be called before the page loads; it sums the
 * browser's `layout-shift` entries (ignoring ones right after a tap). `watchStep` samples where an
 * element is every frame and keeps the biggest one-frame jump, which tells a smooth slide from a snap.
 */
interface Probe { __shift: number; __obs: PerformanceObserver; __step: number }

export const trackShifts = (page: Page) =>
  page.addInitScript(() => {
    const w = window as unknown as Probe
    w.__shift = 0
    w.__obs = new PerformanceObserver((list) => {
      for (const e of list.getEntries() as Array<PerformanceEntry & { value: number; hadRecentInput: boolean }>) {
        if (!e.hadRecentInput) w.__shift += e.value
      }
    })
    w.__obs.observe({ type: "layout-shift", buffered: true })
  })

/** Everything shifted so far (zero for a page that never moved). */
export const shifted = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const w = window as unknown as Probe
    for (const e of w.__obs.takeRecords() as Array<PerformanceEntry & { value: number; hadRecentInput: boolean }>) {
      if (!e.hadRecentInput) w.__shift += e.value
    }
    return w.__shift
  })

/** Start recording the largest per-frame movement of the first element matching `selector`. */
export const watchStep = (page: Page, selector: string) =>
  page.evaluate((sel) => {
    const w = window as unknown as Probe
    w.__step = 0
    let last: number | null = null
    const tick = () => {
      const el = document.querySelector(sel)
      const top = el ? el.getBoundingClientRect().top : null
      if (top !== null && last !== null) w.__step = Math.max(w.__step, Math.abs(top - last))
      last = top
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, selector)

export const largestStep = (page: Page): Promise<number> => page.evaluate(() => (window as unknown as Probe).__step)
