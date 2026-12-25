import type { Page } from "@playwright/test"
import { backToList, expect, openList, test } from "./fixtures.ts"

const scroller = (page: Page) => page.locator(".editor-scroll")
const scrollTop = (page: Page) => scroller(page).evaluate((el) => Math.round(el.scrollTop))
const title = (page: Page) => page.getByLabel("Post title", { exact: true })
const toggle = (page: Page, name: "Preview" | "Edit") => page.locator(".topbar").getByRole("button", { name, exact: true }).tap()
/** Whether something is focused that would raise a phone's keyboard. */
const typing = (page: Page) => page.evaluate(() => !!document.activeElement?.matches("input, textarea, [contenteditable=true]"))

/** A post several screens long, on the smallest phone, left 900px down. */
const longPost = async (page: Page) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await openList(page)
  await page.getByRole("button", { name: "+ New post" }).tap()
  await expect(title(page)).toBeFocused()
  await page.keyboard.type("Long one")
  await page.keyboard.press("Enter")
  for (let i = 1; i <= 12; i++) {
    await page.keyboard.insertText(`Paragraph ${i}. The boats were still asleep when I got there and the gulls had not begun.`)
    await page.keyboard.press("Enter")
  }
  await expect(page.locator(".pp-block")).toHaveCount(13)
  await scroller(page).evaluate((el) => (el.scrollTop = 900))
  await expect.poll(() => scrollTop(page)).toBe(900)
}

test("going to the preview and back leaves the writer where they were, with the keyboard down", async ({ device }) => {
  const a = await device()
  await longPost(a)
  const text = await a.locator(".pp-content").allInnerTexts()
  await toggle(a, "Preview")
  await expect(a.locator(".preview-frame")).toBeVisible()
  await toggle(a, "Edit")
  await expect.poll(() => scrollTop(a)).toBe(900)
  expect(await typing(a)).toBe(false)
  expect(await a.locator(".pp-content").allInnerTexts()).toEqual(text)
})

test("the preview opens at its top and fits the screen, so only the page inside it scrolls", async ({ device }) => {
  const a = await device()
  await longPost(a)
  await toggle(a, "Preview")
  await expect(a.locator(".preview-frame")).toBeVisible()
  await expect.poll(() => scroller(a).evaluate((el) => ({ top: el.scrollTop, spare: el.scrollHeight - el.clientHeight }))).toEqual({ top: 0, spare: 0 })
  const frame = (await a.locator(".preview-frame").boundingBox())!
  expect(Math.round(frame.y + frame.height)).toBe(568)
  const chips = (await a.locator(".theme-chips").boundingBox())!
  const main = (await scroller(a).boundingBox())!
  expect(chips.y).toBeGreaterThanOrEqual(main.y)
})

test("a post reopens where it was left, and a new one still starts at the top ready for its title", async ({ device }) => {
  const a = await device()
  await longPost(a)
  await backToList(a)
  await a.locator(".post-open", { hasText: "Long one" }).tap()
  await expect(a.locator(".pp-block")).toHaveCount(13)
  await expect.poll(() => scrollTop(a)).toBe(900)
  expect(await typing(a)).toBe(false)

  // Left from the preview: it's the editor's place that is kept.
  await toggle(a, "Preview")
  await expect(a.locator(".preview-frame")).toBeVisible()
  await backToList(a)
  await a.locator(".post-open", { hasText: "Long one" }).tap()
  await expect.poll(() => scrollTop(a)).toBe(900)

  await backToList(a)
  await a.getByRole("button", { name: "+ New post" }).tap()
  await expect(title(a)).toBeFocused()
  expect(await scrollTop(a)).toBe(0)
})
