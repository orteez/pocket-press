import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs"
import { gzipSync } from "node:zlib"
import { fileURLToPath } from "node:url"
import { block, expect, openList, openPost, sessionCookie, test, type Device } from "../e2e/fixtures.ts"
import { LONG_TITLE, POSTS, FRAGMENTS, seedLibrary } from "./seed.ts"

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

/**
 * Most a metric may reach. Frames come in 16.7ms steps and a shared machine adds noise, so counts of
 * slow frames get a few spare, layout shift a little slack, and times the usual 30% (plus 8ms).
 * A scroll that really janks (a frame in six over 20ms) is far past these.
 */
const budget = (k: string, b: number) =>
  k.startsWith("frames") ? b + 2
  : /: frames >50ms$/.test(k) ? b + 3
  : /: frames >(20|33)ms$/.test(k) ? b + 8
  : /long tasks/.test(k) ? b + 3
  : /layout shift/.test(k) ? b + 5
  : b * TIME_TOLERANCE + 8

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
    sheet.push(await paintAfter(page, () => page.getByRole("button", { name: "Versions", exact: true }).dispatchEvent("click"), ".sheet-root.is-open"))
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

/**
 * Frame sampler running inside the page: every animation frame's duration, long tasks (>50ms of
 * main thread) and layout shifts, between `start()` and `stop()`.
 */
const installProbe = (page: Device) =>
  page.evaluate(() => {
    const w = window as unknown as { __probe: unknown }
    let frames: Array<number> = [], longTasks: Array<number> = [], shift = 0, running = false, last = 0
    const lt = new PerformanceObserver((l) => { if (running) for (const e of l.getEntries()) longTasks.push(e.duration) })
    lt.observe({ type: "longtask", buffered: false })
    const ls = new PerformanceObserver((l) => {
      if (running) for (const e of l.getEntries() as Array<PerformanceEntry & { value: number; hadRecentInput: boolean }>) if (!e.hadRecentInput) shift += e.value
    })
    ls.observe({ type: "layout-shift", buffered: false })
    const tick = (t: number) => {
      if (running) { frames.push(t - last); last = t }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
    w.__probe = {
      start() { frames = []; longTasks = []; shift = 0; last = performance.now(); running = true },
      stop() {
        running = false
        // takeRecords delivers entries still queued so the last frames aren't lost
        for (const e of lt.takeRecords()) longTasks.push(e.duration)
        for (const e of ls.takeRecords() as Array<PerformanceEntry & { value: number; hadRecentInput: boolean }>) if (!e.hadRecentInput) shift += e.value
        return { frames: frames.slice(1), longTasks, shift }
      }
    }
  })

interface Sample { frames: Array<number>; longTasks: Array<number>; shift: number }
const probeStart = (page: Device) => page.evaluate(() => (window as unknown as { __probe: { start(): void } }).__probe.start())
const probeStop = (page: Device) => page.evaluate(() => (window as unknown as { __probe: { stop(): Sample } }).__probe.stop())

/** One scenario's runs reduced to medians; recorded under "<label> ...". */
const record = (label: string, samples: Array<Sample>) => {
  const per = (f: (s: Sample) => number) => median(samples.map(f))
  const over = (ms: number) => (s: Sample) => s.frames.filter((x) => x > ms).length
  results[`${label}: frames >20ms`] = per(over(20))
  results[`${label}: frames >33ms`] = per(over(33))
  results[`${label}: frames >50ms`] = per(over(50))
  results[`${label}: frame p95 (ms)`] = round(per((s) => p95(s.frames)))
  results[`${label}: long tasks`] = per((s) => s.longTasks.length)
  results[`${label}: layout shift x1000`] = round(per((s) => s.shift) * 1000)
}

/** Move `el.scrollTop` (or the page) down then up in rAF steps, like a thumb flick; resolves after the last frame. */
const scrollRun = (page: Device, selector: string | null, step: number, frames: number) =>
  page.evaluate(
    ({ selector, step, frames }) =>
      new Promise<void>((resolve) => {
        const el = selector ? document.querySelector(selector)! : document.scrollingElement!
        el.scrollTop = 0
        let n = 0
        const go = () => {
          const dir = n < frames / 2 ? 1 : -1
          el.scrollTop += dir * step
          if (++n < frames) requestAnimationFrame(go)
          else requestAnimationFrame(() => resolve())
        }
        requestAnimationFrame(go)
      }),
    { selector, step, frames }
  )

const FRAME_RUNS = 5

test("frames on a larger library", async ({ device, server }) => {
  test.setTimeout(400_000)
  const page = await device()
  // Sign-in returns before the first sync: seeding first would leave the server non-empty and no Welcome post.
  await expect(page.locator(".post-open", { hasText: "Welcome" })).toBeVisible({ timeout: 30_000 })
  await seedLibrary(server, await sessionCookie(page))
  const syncStart = Date.now()
  await page.goto("/")
  await expect.poll(async () => page.locator(".posts-list li").count(), { timeout: 90_000 }).toBe(POSTS + 2)
  await expect(page.locator(".topbar .sync-dot")).toHaveClass(/is-online/, { timeout: 300_000 })
  results["large: first sync of the library (ms)"] = Date.now() - syncStart
  await page.waitForTimeout(4500) // on-demand screens finish loading
  await throttle(page)

  // Cold start with 300 posts: when the list is on screen.
  await page.addInitScript(() => {
    const mo = new MutationObserver(() => {
      if (document.querySelector(".posts-list li")) {
        (window as unknown as { __listAt: number }).__listAt = performance.now()
        mo.disconnect()
      }
    })
    mo.observe(document, { childList: true, subtree: true })
  })
  const listed: Array<number> = []
  for (let i = 0; i < 5; i++) {
    await page.goto("/")
    await page.waitForFunction(() => (window as unknown as { __listAt?: number }).__listAt !== undefined)
    listed.push(await page.evaluate(() => (window as unknown as { __listAt: number }).__listAt))
  }
  results["large: start to list shown (ms)"] = round(median(listed))
  await expect(page.locator(".posts-list li")).toHaveCount(POSTS + 2, { timeout: 30_000 })
  await installProbe(page)

  // Scrolling the posts list, 40px a frame down and back (a fast flick).
  let samples: Array<Sample> = []
  for (let i = 0; i < FRAME_RUNS; i++) {
    await probeStart(page)
    await scrollRun(page, null, 40, 140)
    samples.push(await probeStop(page))
  }
  record("list scroll", samples)

  // Dragging a row sideways with a finger, short of the archive distance (nothing is archived).
  const cdp = await page.context().newCDPSession(page)
  samples = []
  for (let i = 0; i < FRAME_RUNS; i++) {
    await page.evaluate(() => document.scrollingElement!.scrollTo(0, 0))
    const row = (await page.locator(".post-open").nth(3).boundingBox())!
    const x = row.x + row.width * 0.8, y = row.y + 20
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] })
    await page.waitForTimeout(50)
    await probeStart(page)
    for (let s = 1; s <= 24; s++) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x - (80 * s) / 24, y }] })
      await page.waitForTimeout(16)
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
    await page.waitForTimeout(250) // the slide back
    samples.push(await probeStop(page))
  }
  record("row drag", samples)

  // List to editor and back, on a short post and on the 300-block post.
  const timed = async (title: string | RegExp) => {
    const open: Array<number> = [], back: Array<number> = []
    const tasks: Array<number> = []
    for (let i = 0; i < FRAME_RUNS; i++) {
      await probeStart(page)
      open.push(await paintAfter(page, () => page.locator(".post-open", { hasText: title }).first().dispatchEvent("click"), ".pp-block"))
      back.push(await paintAfter(page, () => page.getByRole("button", { name: "‹ Posts" }).dispatchEvent("click"), ".posts-list"))
      tasks.push((await probeStop(page)).longTasks.length)
    }
    return { open: round(median(open)), back: round(median(back)), tasks: median(tasks) }
  }
  const small = await timed("Post 150:")
  results["large: open post (ms)"] = small.open
  results["large: back to list (ms)"] = small.back
  const long = await timed(LONG_TITLE)
  results["long post: open (ms)"] = long.open
  results["long post: back to list (ms)"] = long.back
  results["long post: long tasks opening and closing"] = long.tasks

  // Inside the 300-block post: scroll the editor's own scroll frame.
  await page.locator(".post-open", { hasText: LONG_TITLE }).first().click()
  await page.locator(".pp-block").first().waitFor()
  // Steady state if the sync settles; if it never does, that is what the writer feels, so measure anyway.
  await expect(page.locator(".topbar .sync-dot")).toHaveClass(/is-online/, { timeout: 25_000 }).catch(() => {})
  await page.waitForTimeout(500)
  samples = []
  for (let i = 0; i < FRAME_RUNS; i++) {
    await probeStart(page)
    await scrollRun(page, ".editor-scroll", 60, 140)
    samples.push(await probeStop(page))
  }
  record("editor scroll", samples)

  // Typing 60 characters in the middle of it: key press to the next painted frame.
  await page.locator(".pp-block").nth(150).scrollIntoViewIfNeeded()
  await page.locator(".pp-block").nth(150).locator(".pp-content").click()
  await page.keyboard.press("End")
  const lat = await page.evaluate(async () => {
    const out: Array<number> = []
    const el = document.querySelector(".ProseMirror") as HTMLElement
    for (let i = 0; i < 60; i++) {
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
  results["long post: type a key p50 (ms)"] = round(median(lat))
  results["long post: type a key p95 (ms)"] = round(p95(lat))

  // Enter in the middle of it: key press to the next painted frame. It splits a block, so the
  // editor builds a new one and renumbers nothing, but must not re-walk the whole post.
  const enters: Array<number> = []
  for (let i = 0; i < 20; i++) {
    await page.evaluate(() => {
      const el = document.querySelector(".ProseMirror") as HTMLElement
      const w = window as unknown as { __enterDone?: Promise<number> }
      const start = performance.now()
      w.__enterDone = new Promise<number>((r) => {
        const mo = new MutationObserver(() => {
          mo.disconnect()
          requestAnimationFrame(() => requestAnimationFrame(() => r(performance.now() - start)))
        })
        mo.observe(el, { subtree: true, characterData: true, childList: true })
      })
      return start
    })
    await page.keyboard.press("Enter")
    enters.push(await page.evaluate(() => (window as unknown as { __enterDone: Promise<number> }).__enterDone))
    await page.keyboard.type("y")
  }
  results["long post: press Enter p50 (ms)"] = round(median(enters))
  results["long post: press Enter p95 (ms)"] = round(p95(enters))

  // A sheet over the long post.
  const sheet: Array<number> = []
  samples = []
  for (let i = 0; i < FRAME_RUNS; i++) {
    await probeStart(page)
    sheet.push(await paintAfter(page, () => page.getByRole("button", { name: "Versions", exact: true }).dispatchEvent("click"), ".sheet-root.is-open"))
    await page.keyboard.press("Escape")
    await page.waitForFunction(() => !document.querySelector(".sheet-root.is-open"))
    samples.push(await probeStop(page))
  }
  results["long post: open sheet (ms)"] = round(median(sheet))
  record("sheet", samples)
})

test.afterAll(() => {
  if (process.env.PERF_UPDATE || !existsSync(baselinePath)) {
    writeFileSync(baselinePath, JSON.stringify(results, null, 2) + "\n")
    console.log("baseline written")
    return
  }
  const base = JSON.parse(readFileSync(baselinePath, "utf8")) as Record<string, number>
  if (process.env.PERF_ADD_NEW) {
    // Add metrics the baseline doesn't have yet, leaving every existing key (the byte budgets included) alone.
    for (const [k, v] of Object.entries(results)) base[k] ??= v
    writeFileSync(baselinePath, JSON.stringify(base, null, 2) + "\n")
  }
  const rows: Array<string> = []
  const bad: Array<string> = []
  for (const [k, v] of Object.entries(results)) {
    const b = base[k]
    if (b === undefined) { rows.push(`${k.padEnd(36)} ${v} (new)`); continue }
    const limit = k.startsWith("bytes") ? b * BYTE_TOLERANCE : budget(k, b)
    const ok = v <= limit
    rows.push(`${ok ? " " : "✗"} ${k.padEnd(36)} ${String(v).padStart(8)}  baseline ${b}`)
    if (!ok) bad.push(k)
  }
  console.log("\n" + rows.join("\n"))
  expect(bad, "slower than the baseline").toEqual([])
})
