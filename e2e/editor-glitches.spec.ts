import { block, expect, openList, openPost, test } from "./fixtures.ts"

/** Pretend a keyboard of `height` px is up, as iOS reports it. */
const raiseKeyboard = async (page: import("@playwright/test").Page, height = 300) => {
  const innerHeight = await page.evaluate(() => window.innerHeight)
  await page.evaluate((h) => {
    const vv = window.visualViewport!
    Object.defineProperty(vv, "height", { value: h, configurable: true })
    vv.dispatchEvent(new Event("resize"))
  }, innerHeight - height)
  return innerHeight - height
}

test("a sheet opened while the keyboard is up sits above the keyboard, not behind it", async ({ device }) => {
  const page = await device()
  await openList(page)
  await openPost(page, "Welcome")
  const visibleBottom = await raiseKeyboard(page)
  await page.locator(".pp-editor .ProseMirror").tap()
  await block(page, "b_intro").locator(".pp-pager").tap()
  const sheet = page.locator(".sheet-root.is-open .sheet")
  await expect(sheet).toBeVisible()
  await page.waitForTimeout(400)
  const box = (await sheet.boundingBox())!
  expect(box.y + box.height).toBeLessThanOrEqual(visibleBottom + 1)
})

test("pasted headings and quotes keep their type", async ({ device }) => {
  const page = await device()
  await openList(page)
  await openPost(page, "Welcome")
  await page.locator(".pp-editor .ProseMirror").click()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.press("Enter")
  await page.evaluate(() => {
    const dt = new DataTransfer()
    dt.setData("text/html", "<h2>Pasted heading</h2><blockquote><p>Pasted quote</p></blockquote><p>Pasted text</p>")
    dt.setData("text/plain", "Pasted heading\nPasted quote\nPasted text")
    document.querySelector(".ProseMirror")!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }))
  })
  await expect(page.locator('.pp-block[data-block-type="heading"]', { hasText: "Pasted heading" })).toHaveCount(1)
  await expect(page.locator('.pp-block[data-block-type="quote"]', { hasText: "Pasted quote" })).toHaveCount(1)
})

test("pasted bullet and numbered lists keep their items and formatting", async ({ device }) => {
  const page = await device()
  await openList(page)
  await openPost(page, "Welcome")
  await page.locator(".pp-editor .ProseMirror").click()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.press("Enter")
  await page.evaluate(() => {
    const dt = new DataTransfer()
    dt.setData("text/html", "<ul><li><p>First <strong>item</strong></p></li><li>Second item</li></ul><ol><li>Step one</li><li>Step two</li></ol>")
    dt.setData("text/plain", "First item\nSecond item\nStep one\nStep two")
    document.querySelector(".ProseMirror")!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }))
  })
  const bullets = page.locator('.pp-block[data-block-type="list"][data-ordered="false"]', { hasText: "First item" })
  await expect(bullets).toHaveCount(1)
  await expect(bullets.locator("strong")).toHaveText("item")
  await expect(bullets.locator(".pp-marker")).toHaveText(["•", "•"])
  const ordered = page.locator('.pp-block[data-block-type="list"][data-ordered="true"]', { hasText: "Step one" })
  await expect(ordered).toHaveCount(1)
  await expect(ordered.locator(".pp-marker")).toHaveText(["1.", "2."])
})

test("a sheet keeps its content while it slides away", async ({ device }) => {
  const page = await device()
  await openList(page)
  await openPost(page, "Welcome")
  await block(page, "b_intro").locator(".pp-pager").tap()
  const sheet = page.locator(".sheet", { has: page.locator(".variant-sheet, .sheet-body[inert]") })
  await expect(sheet.locator(".variant-pick").first()).toBeVisible()
  await page.waitForTimeout(400)
  const open = (await sheet.boundingBox())!.height
  await page.keyboard.press("Escape")
  await page.waitForTimeout(60)
  // Mid-slide: the panel is still as tall as it was, and still shows its versions.
  expect((await sheet.boundingBox())!.height).toBeGreaterThanOrEqual(open - 1)
  await expect(sheet.locator(".variant-pick").first()).toBeVisible()
  // Then it's emptied, so nothing hidden stays focusable.
  await expect(sheet.locator(".variant-pick")).toHaveCount(0)
})
