import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs"
import { gzipSync } from "node:zlib"
import { fileURLToPath } from "node:url"
import { block, expect, openList, openPost, test, type Device } from "../e2e/fixtures.ts"

/**
 * Speed budget. Measures what a writer feels on a phone with a CPU 4x slower than this machine:
 *  - bytes shipped (gzip, exact),
 *  - time from a tap to the screen showing the result (median of several runs),
 *  - typing latency (key press to the next painted frame), swipe commit and dropped frames.
 * Results are compared with perf/baseline.json. `PERF_UPDATE=1 pnpm perf` rewrites the baseline.
 */
const root = fileURLToPath(new URL("..", import.meta.url))
const baselinePath = `${root}perf/baseline.json`
const dist = `${root}apps/writer/dist/assets`
const RUNS = 9
const TIME_TOLERANCE = 1.3 // timings may be 30% over the baseline (plus 8ms) before failing
const BYTE_TOLERANCE = 1.02

const median = (xs: Array<number>) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!
const p95 = (xs: Array<number>) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * 0.95))]!
const round = (n: number) => Math.round(n * 10) / 10

const results: Record<string, number> = {}

const throttle = async (page: Device) => {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 })
  return cdp
}

/** Time from now until the next two animation frames have been painted after `act` runs. */
const paintAfter = async (page: Device, act: () => Promise<unknown>, until?: string) => {
  const t0 = await page.evaluate(() => performance.now())
  await act()
  return page.evaluate(
    ({ t0, until }) =>
      new Promise<number>((resolve) => {
        const check = () => {
          if (until && !document.querySelector(until)) return requestAnimationFrame(check)
          requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - t0)))
        }
        check()
      }),
    { t0, until }
  )
}

test.describe.configure({ mode: "serial" })

test("bundle size", () => {
  // What the first screen must download and run, versus everything the app ships.
  const html = readFileSync(`${dist}/../index.html`, "utf8")
  const startup = new Set([...html.matchAll(/(?:src|href)="\/assets\/([^"]+\.js)"/g)].map((m) => m[1]!))
  let js = 0, css = 0, first = 0
  for (const f of readdirSync(dist)) {
    const bytes = gzipSync(readFileSync(`${dist}/${f}`)).length
    if (f.endsWith(".js")) {
      js += bytes
      if (startup.has(f)) first += bytes
    } else if (f.endsWith(".css")) css += bytes
  }
  results["bytes.js.startup.gzip"] = first
  results["bytes.js.total.gzip"] = js
  results["bytes.css.gzip"] = css
})

test("load, open and type", async ({ device }) => {
  const page = await device()
  await throttle(page)

  // Cold start: reload with the app files in the HTTP cache, as every launch after the first is.
  const starts: Array<number> = []
  for (let i = 0; i < RUNS; i++) {
    await page.goto("/")
    await page.locator(".posts-list, .posts-empty").first().waitFor()
    starts.push(await page.evaluate(() => performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? 0))
  }
  results["start: first paint (ms)"] = round(median(starts))
  // When the list actually appeared, noted inside the page rather than polled from outside.
  await page.addInitScript(() => {
    const mo = new MutationObserver(() => {
      if (document.querySelector(".posts-list, .posts-empty")) {
        (window as unknown as { __listAt: number }).__listAt = performance.now()
        mo.disconnect()
      }
    })
    mo.observe(document, { childList: true, subtree: true })
  })
  const listed: Array<number> = []
  for (let i = 0; i < RUNS; i++) {
    await page.goto("/")
    await page.waitForFunction(() => (window as unknown as { __listAt?: number }).__listAt !== undefined)
    listed.push(await page.evaluate(() => (window as unknown as { __listAt: number }).__listAt))
  }
  results["start: list shown (ms)"] = round(median(listed))

  // Posts list to editor, and back.
  await openList(page)
  await page.waitForTimeout(4500) // let the on-demand screens finish loading, as they do for a real writer
  const open: Array<number> = [], back: Array<number> = []
  for (let i = 0; i < RUNS; i++) {
    open.push(await paintAfter(page, () => page.locator(".post-open", { hasText: "Welcome" }).dispatchEvent("click"), ".pp-block"))
    back.push(await paintAfter(page, () => page.getByRole("button", { name: "‹ Posts" }).dispatchEvent("click"), ".posts-list"))
  }
  results["open post (ms)"] = round(median(open))
  results["back to list (ms)"] = round(median(back))

  await openPost(page, "Welcome")

  // Opening and closing a sheet.
  const sheet: Array<number> = []
  for (let i = 0; i < RUNS; i++) {
    sheet.push(await paintAfter(page, () => page.getByRole("button", { name: "Versions" }).dispatchEvent("click"), ".sheet-root.is-open"))
    await page.keyboard.press("Escape")
    await page.waitForFunction(() => !document.querySelector(".sheet-root.is-open"))
  }
  results["open sheet (ms)"] = round(median(sheet))

  // Typing: key press to the next frame after the DOM changed.
  await page.locator(".pp-block[data-block-id=\"b_intro\"] .pp-content").click()
  await page.keyboard.press("End")
  const lat = await page.evaluate(async () => {
    const out: Array<number> = []
    const el = document.querySelector(".ProseMirror") as HTMLElement
    for (let i = 0; i < 40; i++) {
      const t0 = performance.now()
      const done = new Promise<void>((r) => {
        const mo = new MutationObserver(() => {
          mo.disconnect()
          requestAnimationFrame(() => requestAnimationFrame(() => r()))
        })
        mo.observe(el, { subtree: true, characterData: true, childList: true })
      })
      document.execCommand("insertText", false, "x")
      await done
      out.push(performance.now() - t0)
    }
    return out
  })
  results["type a key p50 (ms)"] = round(median(lat))
  results["type a key p95 (ms)"] = round(p95(lat))
})

test("swipe", async ({ device }) => {
  const page = await device()
  await throttle(page)
  await openList(page)
  await openPost(page, "Welcome")
  const box = (await block(page, "b_intro").boundingBox())!
  const cdp = await page.context().newCDPSession(page)
  await page.evaluate(() => {
    const w = window as unknown as { __frames: Array<number>; __stop: boolean }
    w.__frames = []
    w.__stop = false
    let last = performance.now()
    const tick = (t: number) => {
      w.__frames.push(t - last)
      last = t
      if (!w.__stop) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  const commits: Array<number> = []
  for (let i = 0; i < 5; i++) {
    const before = await page.locator(".pp-block[data-block-id=\"b_intro\"] .pp-content").innerText()
    const x = box.x + box.width * 0.7, y = box.y + 20
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] })
    for (let s = 1; s <= 10; s++) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x - (200 * s) / 10, y }] })
      await page.waitForTimeout(16)
    }
    const t0 = await page.evaluate(() => performance.now())
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
    // Release to the new text on screen.
    const t1 = await page.evaluate(
      ([before, t0]) =>
        new Promise<number>((resolve) => {
          const check = () => {
            const now = document.querySelector(".pp-block[data-block-id=\"b_intro\"] .pp-content")?.textContent
            if (now && now !== before) requestAnimationFrame(() => resolve(performance.now() - (t0 as number)))
            else requestAnimationFrame(check)
          }
          check()
        }),
      [before, t0] as const
    )
    commits.push(t1)
    await page.waitForTimeout(400)
  }
  const frames = await page.evaluate(() => {
    const w = window as unknown as { __frames: Array<number>; __stop: boolean }
    w.__stop = true
    return w.__frames
  })
  results["swipe release to new text (ms)"] = round(median(commits))
  // Frames over 50ms are felt as a hitch (at 4x slowdown on a fast machine; this is relative).
  results["frames over 50ms during swipes"] = frames.filter((f) => f > 50).length
})

test.afterAll(() => {
  if (process.env.PERF_UPDATE || !existsSync(baselinePath)) {
    writeFileSync(baselinePath, JSON.stringify(results, null, 2) + "\n")
    console.log("baseline written")
    return
  }
  const base = JSON.parse(readFileSync(baselinePath, "utf8")) as Record<string, number>
  const rows: Array<string> = []
  const bad: Array<string> = []
  for (const [k, v] of Object.entries(results)) {
    const b = base[k]
    if (b === undefined) { rows.push(`${k.padEnd(36)} ${v} (new)`); continue }
    const limit = k.startsWith("bytes") ? b * BYTE_TOLERANCE : k.startsWith("frames") ? b + 2 : b * TIME_TOLERANCE + 8
    const ok = v <= limit
    rows.push(`${ok ? " " : "✗"} ${k.padEnd(36)} ${String(v).padStart(8)}  baseline ${b}`)
    if (!ok) bad.push(k)
  }
  console.log("\n" + rows.join("\n"))
  expect(bad, "slower than the baseline").toEqual([])
})
