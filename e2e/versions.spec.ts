import { apiAs, block, blockText, expect, openList, openPost, openVersions, swipeElement, test, versionCount } from "./fixtures.ts"
import type { Page } from "@playwright/test"

const openDemo = async (device: () => Promise<Page>, mark = "count") => {
  const page = await device()
  await page.addInitScript((m) => localStorage.setItem("pp.versionMark", m), mark)
  await openList(page)
  await openPost(page, "Welcome to PocketPress")
  return page
}

const content = (page: Page, id: string) => block(page, id).locator(".pp-content")
const sheet = (page: Page) => page.locator(".sheet-root.is-open")

/** Select everything in one block, ready to be typed over. */
const selectText = async (page: Page, id: string) => {
  await content(page, id).tap()
  await content(page, id).evaluate((el) => getSelection()!.selectAllChildren(el))
}

test("tapping an arrow switches the version and keeps the caret and keyboard where they were", async ({ device }) => {
  const page = await openDemo(device)
  await content(page, "b_intro").tap()
  const next = block(page, "b_intro").getByRole("button", { name: "Next version" })
  const size = (await next.boundingBox())!
  expect(Math.min(size.width, size.height)).toBeGreaterThanOrEqual(36)
  await next.tap()
  await expect(versionCount(page, "b_intro")).toHaveText("2/3")
  await expect(page.locator(".pp-editor .ProseMirror")).toBeFocused()
  await expect(block(page, "b_intro")).toHaveClass(/pp-focused/)
  await expect(page.locator('[role="status"].sr-only')).toHaveText("Version 2 of 3, Mine 2")
  await next.tap()
  await expect(versionCount(page, "b_intro")).toHaveText("AI 3/3")
  await block(page, "b_intro").getByRole("button", { name: "Previous version" }).tap()
  await expect(versionCount(page, "b_intro")).toHaveText("2/3")
})

test("no word moves back up a line while a paragraph is being typed", async ({ device }) => {
  const page = await openDemo(device)
  await selectText(page, "b_intro")
  await page.keyboard.type("Go")
  const lines = () =>
    content(page, "b_intro").evaluate((el) => {
      const text = el.textContent!
      const node = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!
      const top = el.getBoundingClientRect().top
      return [...text.matchAll(/\S+/g)].map((m) => {
        const r = document.createRange()
        r.setStart(node, m.index)
        r.setEnd(node, m.index + 1)
        return Math.round((r.getBoundingClientRect().top - top) / 10)
      })
    })
  let before = await lines()
  for (const char of " slow mornings are worth every unhurried minute they take from a day that wants to be a sprint, honestly") {
    await page.keyboard.type(char)
    const now = await lines()
    before.forEach((line, i) => expect(now[i], `word ${i} moved back up`).toBeGreaterThanOrEqual(line))
    before = now
  }
})

for (const mark of ["count", "line", "segments", "none"]) {
  test(`putting the caret in a block moves nothing, with the ${mark} mark`, async ({ device }) => {
    const page = await openDemo(device, mark)
    const layout = () =>
      page.locator(".pp-block").evaluateAll((els) => els.map((el) => {
        const r = el.getBoundingClientRect()
        const c = el.querySelector(".pp-content")?.getBoundingClientRect()
        return [Math.round(r.top + window.scrollY), Math.round(r.height), Math.round(c?.width ?? 0), Math.round(c?.height ?? 0)]
      }))
    const rest = await layout()
    await content(page, "b_intro").tap()
    await expect(block(page, "b_intro")).toHaveClass(/pp-focused/)
    const scrolled = await layout()
    // Focusing may scroll the page, so compare each block against the first.
    const relative = (l: Array<Array<number>>) => l.map(([top, ...size]) => [top! - l[0]![0]!, ...size])
    expect(relative(scrolled)).toEqual(relative(rest))
    const nav = block(page, "b_intro").getByRole("button", { name: "Next version" })
    if (mark === "none") await expect(nav).toBeHidden()
    else await expect(nav).toBeVisible()
  })
}

for (const width of [320, 390]) {
  test(`the count never sits on the text at ${width}px`, async ({ device }) => {
    const page = await openDemo(device)
    await page.setViewportSize({ width, height: 700 })
    for (const id of ["b_title", "b_intro", "b_conflict"]) {
      await content(page, id).tap()
      // Every length of last line: a few letters more each time, until it has wrapped more than once.
      for (let i = 0; i < 24; i++) {
        const overlaps = await block(page, id).evaluate((el) => {
          const range = document.createRange()
          range.selectNodeContents(el.querySelector(".pp-content")!)
          const text = [...range.getClientRects()]
          const bounds = el.getBoundingClientRect()
          return [...el.querySelectorAll(".pp-control button")].filter((b) => (b as HTMLElement).checkVisibility({ visibilityProperty: true })).flatMap((b) => {
            // The glyph, not the finger-sized target around it.
            const glyph = document.createRange()
            glyph.selectNodeContents(b)
            const g = glyph.getBoundingClientRect()
            const inside = g.left >= bounds.left && g.right <= bounds.right && g.bottom <= bounds.bottom + 1
            const hit = text.some((t) => t.left < g.right - 1 && t.right > g.left + 1 && t.top < g.bottom - 4 && t.bottom > g.top + 4)
            return !inside || hit ? [`${b.textContent} with ${el.textContent}`] : []
          })
        })
        expect(overlaps).toEqual([])
        await page.keyboard.press("End")
        await page.keyboard.type(" um")
      }
    }
  })
}

test("an empty version keeps the block one line tall", async ({ device }) => {
  const page = await openDemo(device)
  await content(page, "b_quote").tap()
  await page.getByRole("button", { name: "+ Version" }).tap()
  const height = async () => (await block(page, "b_quote").boundingBox())!.height
  await selectText(page, "b_quote")
  await page.keyboard.type("x")
  const oneLine = await height()
  await page.keyboard.press("Backspace")
  await expect(block(page, "b_quote")).toHaveClass(/pp-open-end/)
  expect(await height()).toBe(oneLine)
  await expect(versionCount(page, "b_quote")).toHaveText("2/2")
})

test("browsing a conflict keeps it until the writer picks a version", async ({ device, server }) => {
  const page = await openDemo(device)
  const api = apiAs(server, page)
  const count = versionCount(page, "b_conflict")
  await expect(count).toHaveText("Pick one")
  await content(page, "b_conflict").tap()
  await expect(block(page, "b_conflict").getByRole("button", { name: "Next version" })).toBeHidden()
  await page.keyboard.press("ControlOrMeta+Alt+ArrowRight")
  await expect.poll(() => blockText(page, "b_conflict")).toBe("And this version on my phone, at the same time.")
  const postId = new URL(page.url()).searchParams.get("post")!
  const stored = async () => {
    const { body } = await api<{ blocks: Array<{ id: string; activeId: string; conflict?: boolean }> }>(`/posts/${postId}`)
    const b = body.blocks.find((x) => x.id === "b_conflict")!
    return [b.activeId, b.conflict ?? false]
  }
  await expect.poll(stored).toEqual(["v_c1~op_demo", true])
  await expect(count).toHaveText("Pick one")
  await count.tap()
  await sheet(page).locator(".variant-pick").first().tap()
  await expect(count).toHaveText("1/2")
  await expect.poll(stored).toEqual(["v_c1", false])
})

test("switching while a word is still being composed leaves the other version as it was", async ({ device }) => {
  const page = await openDemo(device)
  await content(page, "b_intro").tap()
  await page.keyboard.press("End")
  // Which version was on screen each time the browser committed a composition.
  await page.evaluate(() => {
    const w = window as unknown as { committed: Array<string> }
    w.committed = []
    document.addEventListener("compositionend", () => w.committed.push(document.querySelector('[data-block-id="b_intro"] .pp-count')!.textContent!), true)
  })
  const cdp = await page.context().newCDPSession(page)
  // What a phone keyboard does before a word is committed.
  await cdp.send("Input.imeSetComposition", { text: " zzz", selectionStart: 4, selectionEnd: 4 })
  await expect(content(page, "b_intro")).toContainText("zzz")
  await block(page, "b_intro").getByRole("button", { name: "Next version" }).tap()
  await expect(versionCount(page, "b_intro")).toHaveText("2/3")
  // Committed while the version it was typed in was still the one shown.
  expect(await page.evaluate(() => (window as unknown as { committed: Array<string> }).committed)).toEqual(["1/3"])
  expect(await blockText(page, "b_intro")).toBe("For years my mornings were a sprint: coffee, inbox, calendar, gone, before a single thought of my own.")
  await block(page, "b_intro").getByRole("button", { name: "Previous version" }).tap()
  await expect(versionCount(page, "b_intro")).toHaveText("1/3")
  expect((await blockText(page, "b_intro")).match(/zzz/g)).toHaveLength(1)
})

test("a swipe that starts on the count flips once and opens no sheet", async ({ device }) => {
  const page = await openDemo(device)
  await swipeElement(page, versionCount(page, "b_intro"), -200)
  await expect(versionCount(page, "b_intro")).toHaveText("2/3")
  await page.waitForTimeout(500)
  await expect(versionCount(page, "b_intro")).toHaveText("2/3")
  await expect(sheet(page)).toHaveCount(0)
})

test("the incoming version never slides over the one on screen, whichever way the writer drags", async ({ device }) => {
  const page = await openDemo(device)
  await page.emulateMedia({ reducedMotion: "no-preference" })
  // A second version much taller than the first, then back to the first.
  await content(page, "b_quote").tap()
  await page.getByRole("button", { name: "+ Version" }).tap()
  await page.keyboard.press("End")
  await page.keyboard.type(" Not the post, not the inbox, not the meeting that could have been a note, and certainly not the news.")
  await block(page, "b_quote").getByRole("button", { name: "Previous version" }).tap()
  await expect(versionCount(page, "b_quote")).toHaveText("1/2")

  const quote = block(page, "b_quote")
  const box = (await quote.boundingBox())!
  const cdp = await page.context().newCDPSession(page)
  const y = box.y + 15
  for (const direction of [-1, 1]) {
    // Every frame the incoming card is up, note the space between the two and the block's height.
    await quote.evaluate((el, direction) => {
      const w = window as unknown as { frames_: Array<[number, number]>; sampling: number }
      // Each pass has its own loop: the one before stops as soon as this number moves on.
      const pass = (w.sampling = direction)
      const frames: Array<[number, number]> = (w.frames_ = [])
      const sample = () => {
        const peek = el.querySelector(".pp-peek.is-visible")
        if (peek) {
          const on = el.querySelector(".pp-track")!.getBoundingClientRect()
          const next = peek.getBoundingClientRect()
          const space = direction < 0 ? next.left - on.right : on.left - next.right
          frames.push([Math.round(space), Math.round(el.getBoundingClientRect().height)])
        }
        if (w.sampling === pass) requestAnimationFrame(sample)
      }
      sample()
    }, direction)

    const x = box.x + box.width * (direction < 0 ? 0.8 : 0.2)
    const move = (dx: number) => cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + direction * dx, y }] })
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] })
    for (let i = 1; i <= 8; i++) {
      await move((box.width * 0.6 * i) / 8)
      await page.waitForTimeout(16)
    }
    // Far enough to see what is coming, and which one it is.
    const tag = quote.locator(".pp-peek-tag")
    await expect(tag).toHaveText("2/2")
    const label = (await tag.boundingBox())!
    expect(label.x).toBeGreaterThanOrEqual(box.x)
    expect(label.x + label.width).toBeLessThanOrEqual(box.x + box.width)
    expect(await quote.locator(".pp-peek-text").evaluate((el) => el.scrollHeight)).toBeGreaterThan(box.height)

    // Back nearly to the start and let go: nothing switches, and the card leaves the way it came.
    for (let i = 7; i >= 0; i--) {
      await move(15 + ((box.width * 0.6 - 15) * i) / 8)
      await page.waitForTimeout(16)
    }
    await page.waitForTimeout(100)
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
    await expect(quote.locator(".pp-peek")).toBeHidden()
    const frames = await page.evaluate(() => {
      const w = window as unknown as { frames_: Array<[number, number]>; sampling: number }
      w.sampling = 0
      return w.frames_
    })
    expect(frames.length).toBeGreaterThan(10)
    // A full block width plus the gap apart: 28px between the two texts, and the block never changes height.
    expect([...new Set(frames.map(([space]) => space))]).toEqual([28])
    expect([...new Set(frames.map(([, height]) => height))]).toEqual([Math.round(box.height)])
    await expect(versionCount(page, "b_quote")).toHaveText("1/2")
  }
  await cdp.detach()
})

test("after a version is deleted, Undo waits above the sheet and leaves the list in view", async ({ device }) => {
  const page = await openDemo(device)
  await page.setViewportSize({ width: 320, height: 568 })
  await openVersions(page, "b_intro")
  const tags = sheet(page).locator(".variant-tag")
  const toast = page.locator(".undo-bar")
  const remove = sheet(page).getByRole("button", { name: "Delete version: Mine 2" })

  await remove.tap()
  await expect(tags).toHaveText(["Original", "AI · tighten"])
  // Its entrance, even cut to a millisecond, starts above the screen: wait until it has landed.
  await expect.poll(async () => (await toast.boundingBox())!.y).toBeGreaterThanOrEqual(0)
  const bar = (await toast.boundingBox())!
  const list = (await sheet(page).locator(".variant-sheet ul").boundingBox())!
  expect(bar.y + bar.height).toBeLessThanOrEqual(list.y)
  await toast.getByRole("button", { name: "Undo" }).tap()
  await expect(tags).toHaveText(["Original", "Mine 2", "AI · tighten"])
  await expect(toast).toHaveCount(0)

  // Closing the sheet moves the same toast down to its usual place.
  await remove.tap()
  const node = (await toast.elementHandle())!
  await page.keyboard.press("Escape")
  await expect(sheet(page)).toHaveCount(0)
  await expect.poll(async () => (await toast.boundingBox())!.y).toBeGreaterThan(568 / 2)
  expect(await node.evaluate((el) => el.isConnected)).toBe(true)
})
