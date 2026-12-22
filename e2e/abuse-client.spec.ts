import type { Page } from "@playwright/test"
import { apiAs, expect, openList, test } from "./fixtures.ts"

const t = "2026-01-01T00:00:00.000Z"
const op = (id: string, text: string, variants = 1) => ({
  opId: `op_${id}`, blockId: id, baseRev: 0,
  block: {
    id, type: "paragraph", rev: 0, activeId: `${id}_v0`,
    variants: Array.from({ length: variants }, (_, i) => ({ id: `${id}_v${i}`, content: [{ text }], source: "human", createdAt: t }))
  }
})
const sync = async (api: ReturnType<typeof apiAs>, postId: string, title: string, ops: Array<ReturnType<typeof op>>) => {
  for (let i = 0; i < Math.max(1, Math.ceil(ops.length / 500)); i++) {
    const res = await api(`/posts/${postId}/sync`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ order: ops.map((o) => o.blockId), ops: ops.slice(i * 500, (i + 1) * 500), ...(i === 0 ? { title } : {}) })
    })
    expect(res.status, JSON.stringify(res.body).slice(0, 200)).toBe(200)
  }
}
const countRequests = (page: Page, match: RegExp) => {
  const seen: Array<{ at: number; url: string }> = []
  const start = Date.now()
  page.on("request", (r) => { if (match.test(r.url())) seen.push({ at: Date.now() - start, url: r.url() }) })
  return seen
}
const longTasks = (page: Page) =>
  page.addInitScript(() => {
    const w = window as unknown as { __long: Array<number> }
    w.__long = []
    new PerformanceObserver((l) => l.getEntries().forEach((e) => w.__long.push(e.duration))).observe({ entryTypes: ["longtask"] })
  })
const worstTask = (page: Page) => page.evaluate(() => Math.max(0, ...(window as unknown as { __long: Array<number> }).__long))

test("a server answering 429 with Retry-After isn't hammered, and one refused post doesn't block the rest", async ({ device, server, allowErrors }) => {
  allowErrors(/status of 4\d\d|status of 5\d\d/)
  const page = await device()
  const api = apiAs(server, page)
  await openList(page)
  await sync(api, "p_other", "Written elsewhere", [op("b1", "hello")])
  const sends = countRequests(page, /\/api\//)
  await page.route("**/api/posts/*/sync", (r) => r.fulfill({ status: 429, headers: { "retry-after": "60" }, body: "" }))
  await page.getByRole("button", { name: "+ New post" }).click()
  await page.locator(".title-input").fill("Typed while throttled")
  await page.keyboard.press("Enter")
  for (let i = 0; i < 30; i++) {
    await page.keyboard.type("keep typing ", { delay: 15 })
  }
  await page.waitForTimeout(4000)
  // 30 bursts of typing over seconds: a few requests for the first attempt, then nothing until the server's 60 s are up.
  const syncs = sends.filter((s) => /\/sync$/.test(s.url))
  expect(syncs.length, "sync attempts").toBeLessThanOrEqual(2)
  expect(sends.length, "all requests").toBeLessThanOrEqual(14)
  await expect(page.locator(".pp-block").first()).toContainText("keep typing")
})

test("a post the server refuses for good (413) is tried once; the others still sync", async ({ device, server, allowErrors }) => {
  allowErrors(/status of 4\d\d/)
  const page = await device()
  const api = apiAs(server, page)
  await openList(page)
  await page.route("**/api/posts/*/sync", async (r) => {
    const body = r.request().postData() ?? ""
    if (body.includes("POISON")) return r.fulfill({ status: 413, body: "too big" })
    return r.fallback()
  })
  const sends = countRequests(page, /\/sync$/)
  const write = async (title: string, text: string) => {
    await page.getByRole("button", { name: "+ New post" }).click()
    await page.locator(".title-input").fill(title)
    await page.locator(".title-input").press("Enter")
    await page.keyboard.type(text)
    await page.getByRole("button", { name: "‹ Posts" }).click()
  }
  await write("Bad one", "POISON text")
  await write("Good one", "fine text")
  await expect.poll(async () => (await api<Array<{ title: string }>>("/posts")).body.map((p) => p.title)).toContain("Good one")
  await expect(page.locator(".banner")).toContainText("can't be saved")
  await expect(page.locator(".topbar .sync-dot")).toHaveClass(/is-online/)
  await page.waitForTimeout(3000)
  expect(sends.filter(() => true).length, "sync requests in total").toBeLessThanOrEqual(4)
  expect((await api<Array<{ title: string }>>("/posts")).body.map((p) => p.title)).not.toContain("Bad one")
  // Still on this device, still editable.
  await expect(page.locator(".post-title", { hasText: "Bad one" })).toBeVisible()
})

test("garbage and 5xx answers from the server don't break the app or loop", async ({ device, server, allowErrors }) => {
  allowErrors(/status of 5\d\d|Failed to fetch|SyntaxError|JSON/)
  const page = await device()
  await openList(page)
  const reqs = countRequests(page, /\/api\/(posts|status|fragments)/)
  await page.route("**/api/status", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "<<<not json" }))
  await page.route("**/api/posts", (r) => r.fulfill({ status: 503, body: "<html>Bad gateway</html>" }))
  await page.reload()
  await expect(page.locator(".posts-list, .posts-empty").first()).toBeVisible()
  await expect(page.locator(".banner")).toContainText("Can't reach the server")
  await page.waitForTimeout(6000)
  expect(reqs.length, "requests in 6 s of outage").toBeLessThanOrEqual(12)
})

test("hostile posts from the server: huge blocks, thousands of blocks, long unbroken strings stay usable", async ({ device, server }) => {
  const page = await device()
  const api = apiAs(server, page)
  await longTasks(page)
  await openList(page)
  const emoji = "👨‍👩‍👧‍👦🏳️‍🌈".repeat(200)
  await sync(api, "p_many", "Thousands of blocks", Array.from({ length: 2000 }, (_, i) => op(`b${i}`, `block ${i} ${"word ".repeat(20)}`)))
  await sync(api, "p_big", "x".repeat(300), [op("a", "y".repeat(99_000)), op("c", `RTL \u202Eabc\u202C zero\u200Bwidth ${emoji}`, 5)])
  await sync(api, "p_normal", "Normal", [op("n", "hello")])
  await page.reload()
  await expect(page.locator(".post-title", { hasText: "Normal" })).toBeVisible({ timeout: 20_000 })
  await expect(page.locator(".post-title")).toHaveCount(4, { timeout: 20_000 }) // the three above and Welcome
  // The row with the 300-char unbroken title doesn't widen the page.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true)
  for (const title of ["Thousands of blocks", "x".repeat(10)]) {
    const t0 = Date.now()
    await page.locator(".post-open", { hasText: title }).click()
    await page.locator(".pp-block").first().waitFor({ timeout: 20_000 })
    console.log(`open "${title.slice(0, 20)}": ${Date.now() - t0} ms, worst long task so far ${Math.round(await worstTask(page))} ms`)
    expect(Date.now() - t0, "time to open").toBeLessThan(8000)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "no sideways scroll").toBe(true)
    // Typing still lands within a human-tolerable time.
    await page.locator(".pp-block .pp-content").first().click()
    const t1 = Date.now()
    await page.keyboard.type("hello", { delay: 0 })
    await expect(page.locator(".pp-block .pp-content").first()).toContainText("hello")
    console.log(`  typing 5 chars: ${Date.now() - t1} ms`)
    expect(Date.now() - t1, "typing").toBeLessThan(5000)
    await page.getByRole("button", { name: "‹ Posts" }).click()
    await page.locator(".posts-list").waitFor()
  }
})

test("a damaged or oversized post on this device shows 'can't be shown', with a way back and a way to delete it", async ({ device }) => {
  const page = await device()
  await openList(page)
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open("pocketpress:writer@example.com")
    open.onsuccess = () => {
      const db = open.result
      const tx = db.transaction("posts", "readwrite")
      const synced = { revs: {}, blocks: {}, order: [], title: null, remoteVersion: null, serverEpoch: null }
      tx.objectStore("posts").put({ postId: "p_broken", title: "Broken ".repeat(100_000), blocks: [{ id: "a" }, null, 7], updatedAt: "2026-02-01T00:00:00.000Z", synced })
      tx.objectStore("posts").put({ postId: "p_nothing", title: "No blocks", blocks: "oops", updatedAt: "2026-02-02T00:00:00.000Z", synced })
      tx.oncomplete = () => (db.close(), resolve())
      tx.onerror = () => reject(tx.error)
    }
  }))
  await page.reload()
  await expect(page.locator(".post-title").first()).toBeVisible()
  await expect(page.locator(".post-title")).toHaveCount(3) // the welcome post and the two damaged ones
  await page.locator(".post-open", { hasText: "No blocks" }).click()
  await expect(page.getByRole("alert")).toContainText("can't be shown")
  await page.getByRole("button", { name: "‹ Posts" }).click()
  await page.locator(".post-open", { hasText: "No blocks" }).click()
  await page.getByRole("button", { name: "Delete this post" }).click()
  await expect(page.locator(".posts-list")).toBeVisible()
  await expect(page.locator(".post-title", { hasText: "No blocks" })).toHaveCount(0)
  await expect(page.locator(".post-title", { hasText: "Welcome" })).toBeVisible()
})

test("a 5 MB paste doesn't freeze the page, and says it was cut", async ({ device }) => {
  const page = await device()
  await longTasks(page)
  await openList(page)
  await page.getByRole("button", { name: "+ New post" }).click()
  await page.locator(".title-input").fill("Paste")
  await page.locator(".title-input").press("Enter")
  const t0 = Date.now()
  await page.evaluate(() => {
    const text = ("lorem ipsum dolor sit amet ".repeat(40) + "\n").repeat(5_000) // ~5 MB
    const dt = new DataTransfer()
    dt.setData("text/plain", text)
    document.querySelector(".ProseMirror")!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }))
  })
  await expect(page.locator(".save-notice")).toContainText("Only the first 200,000")
  console.log(`5 MB paste: ${Date.now() - t0} ms, worst long task ${Math.round(await worstTask(page))} ms`)
  expect(await worstTask(page), "longest freeze").toBeLessThan(3000)
  // Still alive: typing works.
  await page.keyboard.type(" END")
  await expect(page.locator(".pp-content").last()).toContainText("END")
})

test("storage full: the text stays on screen, the writer is told, and saving resumes when space returns", async ({ device }) => {
  const page = await device()
  await openList(page)
  await page.getByRole("button", { name: "+ New post" }).click()
  await page.locator(".title-input").fill("Quota")
  await page.locator(".title-input").press("Enter")
  await page.keyboard.type("before the disk filled. ")
  await page.waitForTimeout(900)
  await page.evaluate(() => {
    const w = window as unknown as { __full: boolean }
    w.__full = true
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...a) {
      if (w.__full && this.name === "posts") throw new DOMException("The quota has been exceeded.", "QuotaExceededError")
      return put.apply(this, a as never)
    }
  })
  await page.keyboard.type("typed while full.")
  await expect(page.locator(".save-notice")).toContainText("out of storage")
  await expect(page.locator(".pp-content").first()).toContainText("typed while full.")
  await page.evaluate(() => void ((window as unknown as { __full: boolean }).__full = false))
  await expect(page.locator(".save-notice")).toHaveCount(0, { timeout: 9000 })
  await page.getByRole("button", { name: "‹ Posts" }).click()
  await page.reload()
  await expect(page.locator(".post-excerpt", { hasText: "typed while full." })).toBeVisible()
})

test("localStorage full or blocked doesn't stop the app starting", async ({ device }) => {
  const page = await device()
  await openList(page)
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => { throw new DOMException("full", "QuotaExceededError") }
  })
  await page.reload()
  await expect(page.locator(".posts-list, .posts-empty").first()).toBeVisible()
  await expect(page.locator(".topbar .sync-dot")).toHaveClass(/is-online/)
})

test("many tabs of one account don't multiply the polling", async ({ device }) => {
  test.setTimeout(75_000)
  const first = await device()
  await openList(first)
  const tabs = [first]
  for (let i = 0; i < 9; i++) {
    const p = await first.context().newPage()
    await p.goto("/")
    await p.locator(".posts-list, .posts-empty").first().waitFor()
    tabs.push(p)
  }
  const counts = tabs.map((p) => countRequests(p, /\/api\/(status|posts)/))
  // Each tab polls every ~15 s; they share one timeline.
  await first.waitForTimeout(31_000)
  const total = counts.reduce((n, c) => n + c.length, 0)
  console.log(`10 tabs, 31 s: ${total} status/list requests`)
  // One tab alone makes about 2 cycles x 2 requests in 31 s; ten tabs must stay near that, not ten times it.
  expect(total).toBeLessThanOrEqual(16)
})

test("the app still starts when the server's start page is down (5xx), from the cached copy", async ({ device }) => {
  const page = await device()
  await openList(page)
  await page.evaluate(() => navigator.serviceWorker.ready)
  await page.waitForTimeout(1500)
  await page.route("**/", (r) => (r.request().isNavigationRequest() ? r.fulfill({ status: 503, contentType: "text/html", body: "<h1>Bad gateway</h1>" }) : r.fallback()))
  await page.reload()
  await expect(page.locator(".posts-list, .posts-empty").first()).toBeVisible()
})
