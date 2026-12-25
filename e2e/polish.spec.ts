import { block, expect, openList, openPost, openVersions, test } from "./fixtures.ts"
import { TestServer } from "./server.ts"

/** Small things on a small phone (320x568). */
const withAi = test.extend<{ server: TestServer }>({
  server: async ({}, use, info) => {
    const server = await TestServer.start({ AI_FAKE: "1" })
    await use(server)
    await server.stop()
    if (info.status !== info.expectedStatus) await info.attach("server.log", { body: server.log })
  }
})

const SMALL = { width: 320, height: 568 }

withAi("the AI actions under a block's versions are two separate finger-sized buttons", async ({ device }) => {
  const a = await device()
  await a.setViewportSize(SMALL)
  await openList(a)
  await openPost(a, "Welcome")
  await openVersions(a, "b_help")
  const sheet = a.getByRole("dialog", { name: "Versions" })
  await expect(sheet.getByRole("button", { name: "Fix mistakes" })).toBeVisible()
  await expect.poll(async () => {
    const s = (await sheet.getByRole("button", { name: "Suggest wording" }).boundingBox())!
    const f = (await sheet.getByRole("button", { name: "Fix mistakes" }).boundingBox())!
    return {
      apart: f.x - (s.x + s.width) >= 16 || f.y >= s.y + s.height,
      tall: s.height >= 44 && f.height >= 44,
      onScreen: f.x + f.width <= SMALL.width
    }
  }).toEqual({ apart: true, tall: true, onScreen: true })
})

/** The panel's button is inside it and on screen, and the panel has nothing to scroll to sideways. */
const fits = async (panel: import("@playwright/test").Locator, name: string) => {
  const button = panel.getByRole("button", { name, exact: true })
  await expect(button).toBeVisible()
  await expect.configure({ soft: true }).poll(async () => {
    const b = (await button.boundingBox())!
    const p = (await panel.boundingBox())!
    return {
      inside: b.x >= p.x && b.x + b.width <= p.x + p.width,
      onScreen: b.x + b.width <= SMALL.width,
      scrolls: await panel.evaluate((el) => el.scrollWidth > el.clientWidth)
    }
  }, name).toEqual({ inside: true, onScreen: true, scrolls: false })
}

withAi("the Add and Suggest buttons beside a field fit a 320px phone", async ({ device }) => {
  const a = await device()
  await a.setViewportSize(SMALL)
  await openList(a)
  await openPost(a, "Welcome")

  // Alt: select a word of the quote, as a long press would.
  const quote = block(a, "b_quote").locator(".pp-content")
  await quote.click()
  await quote.evaluate((el) => {
    const text = el.firstChild!
    const i = text.textContent!.indexOf("kettle")
    getSelection()!.setBaseAndExtent(text, i, text, i + "kettle".length)
  })
  await a.getByRole("button", { name: "Alt", exact: true }).tap()
  await fits(a.locator(".alt-popover"), "Add")
  await a.getByRole("button", { name: "Close phrase picker" }).tap()

  await quote.click()
  await a.keyboard.press("Shift+Home")
  await a.getByRole("button", { name: "Link" }).tap()
  const link = a.locator(".sheet-root.is-open .sheet")
  await fits(link, "Add")
  await a.keyboard.press("Escape")
  await expect(a.locator(".sheet-root.is-open")).toHaveCount(0)

  await openVersions(a, "b_help")
  await a.getByRole("dialog", { name: "Versions" }).getByRole("button", { name: "Suggest wording" }).tap()
  await fits(a.getByRole("dialog", { name: "Suggest wording" }), "Suggest")
})

test("a post's excerpt in the list starts at its prose, not its heading", async ({ device }) => {
  const a = await device()
  await openList(a)
  await expect(a.locator(".post-open", { hasText: "Welcome" }).locator(".post-excerpt")).toHaveText(/^I used to treat mornings as a race\./)
})

test("a divider has the same room above and below it", async ({ device }) => {
  const a = await device()
  await a.setViewportSize(SMALL)
  await openList(a)
  await openPost(a, "Welcome")
  await expect.poll(async () => {
    const line = (await a.locator(".pp-editor hr").boundingBox())!
    // The text on either side of it.
    const above = (await block(a, "b_quote").locator(".pp-content").boundingBox())!
    const below = (await block(a, "b_conflict").locator(".pp-content").boundingBox())!
    return Math.abs((line.y - (above.y + above.height)) - (below.y - (line.y + line.height)))
  }).toBeLessThanOrEqual(1)
})

for (const size of [SMALL, { width: 1100, height: 700 }]) {
  test(`closed sheets stay out of sight when the editor scrolls to the end of a post, ${size.width}x${size.height}`, async ({ device }) => {
    const a = await device()
    await a.setViewportSize(size)
    await openList(a)
    await openPost(a, "Welcome")
    // What "show this block" in Editor's read does, and much like the browser revealing a caret.
    await a.locator(".pp-block").last().evaluate((el) => el.scrollIntoView({ block: "center" }))
    expect(await a.evaluate(() => ({
      frame: document.querySelector(".editor-frame")!.scrollTop,
      peeking: [...document.querySelectorAll(".sheet-root:not(.is-open) .sheet")]
        .filter((s) => s.getBoundingClientRect().top < innerHeight).map((s) => s.getAttribute("aria-label"))
    }))).toEqual({ frame: 0, peeking: [] })
  })
}
