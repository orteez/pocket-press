import type { Page } from "@playwright/test"
import { block, blockText, expect, openList, openPost, signIn, test } from "./fixtures.ts"

const ORIGINAL = "Nothing is so urgent that it can't wait for the kettle."

const openDemo = async (device: (email?: string | null) => Promise<Page>) => {
  const page = await device()
  await openList(page)
  await openPost(page, "Welcome to PocketPress")
  return page
}

/** Select a word of the quote, as a long press would. */
const select = async (page: Page, word: string) => {
  await block(page, "b_quote").locator(".pp-content").click()
  await page.evaluate((word) => {
    const el = document.querySelector('.pp-block[data-block-id="b_quote"] .pp-content')!
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      const i = text.textContent!.indexOf(word)
      if (i < 0) continue
      getSelection()!.setBaseAndExtent(text, i, text, i + word.length)
      return
    }
  }, word)
  await expect(page.getByRole("button", { name: "Alt", exact: true })).toBeEnabled()
}

const alt = (page: Page) => page.getByRole("button", { name: "Alt", exact: true })
const popover = (page: Page) => page.locator(".alt-popover")
const field = (page: Page) => popover(page).getByRole("textbox", { name: "Another way to say it" })
const marks = (page: Page) => block(page, "b_quote").locator(".pp-alt, .pp-alt-pending")
const text = async (page: Page) => (await blockText(page, "b_quote")).trim()

test("tapping Alt on a selected word opens a field that is ready to type in", async ({ device }) => {
  const page = await openDemo(device)
  await select(page, "kettle")
  await alt(page).tap()
  await expect(field(page)).toBeFocused()
  await expect(popover(page)).toContainText("Instead of “kettle”")
  await expect(block(page, "b_quote").locator(".pp-alt-pending")).toHaveText("kettle")
  // Nothing is changed or marked yet.
  await expect(block(page, "b_quote").locator(".pp-alt")).toHaveCount(0)

  await page.keyboard.type("teapot")
  await page.keyboard.press("Enter")
  await expect(popover(page).locator(".chip-main")).toHaveText(["kettle", "teapot"])
  await expect(block(page, "b_quote").locator(".pp-alt")).toHaveText("teapot")
  await expect(field(page)).toBeFocused()

  // Closing goes back to writing, after the phrase: typing adds to the text, never over it.
  await popover(page).getByRole("button", { name: "Close phrase picker" }).tap()
  await expect(popover(page)).toHaveCount(0)
  await page.keyboard.type(" pot")
  await expect.poll(() => text(page)).toBe(ORIGINAL.replace("kettle", "teapot pot"))
})

test("closing the field without typing leaves no mark, and the caret after the word", async ({ device }) => {
  const page = await openDemo(device)
  for (const dismiss of [
    () => popover(page).getByRole("button", { name: "Close phrase picker" }).tap(),
    () => page.keyboard.press("Escape"),
    () => page.keyboard.press("Enter"),
    () => page.getByRole("textbox", { name: "Post title" }).tap()
  ]) {
    await select(page, "kettle")
    await alt(page).tap()
    await expect(field(page)).toBeFocused()
    await dismiss()
    await expect(popover(page)).toHaveCount(0)
    await expect(marks(page)).toHaveCount(0)
    expect(await text(page)).toBe(ORIGINAL)
  }
  await select(page, "kettle")
  await alt(page).tap()
  await popover(page).getByRole("button", { name: "Close phrase picker" }).tap()
  await page.keyboard.type("s")
  await expect.poll(() => text(page)).toBe(ORIGINAL.replace("kettle", "kettles"))
})

test("words typed but not added are kept as an alternative when the writer taps away", async ({ device }) => {
  const page = await openDemo(device)
  await select(page, "kettle")
  await alt(page).tap()
  await page.keyboard.type("teapot")
  await page.getByRole("textbox", { name: "Post title" }).tap()
  await expect(popover(page)).toHaveCount(0)
  expect(await text(page)).toBe(ORIGINAL)
  await block(page, "b_quote").locator(".pp-alt").tap()
  await expect(popover(page).locator(".chip-main")).toHaveText(["kettle", "teapot"])
  await expect(popover(page).locator(".chip.is-active .chip-main")).toHaveText("kettle")
})

test("one undo takes back a new alternative and leaves plain text", async ({ device }) => {
  const page = await openDemo(device)
  await select(page, "kettle")
  await alt(page).tap()
  await page.keyboard.type("teapot")
  await page.keyboard.press("Enter")
  await popover(page).getByRole("button", { name: "Close phrase picker" }).tap()
  await page.keyboard.press("ControlOrMeta+z")
  await expect.poll(() => text(page)).toBe(ORIGINAL)
  await expect(marks(page)).toHaveCount(0)
})

test("Alt on a phrase that already has alternatives opens them and drops none", async ({ device }) => {
  const page = await openDemo(device)
  await select(page, "kettle")
  await alt(page).tap()
  await page.keyboard.type("teapot")
  await page.keyboard.press("Enter")
  await popover(page).getByRole("button", { name: "Close phrase picker" }).tap()
  await select(page, "teapot")
  await alt(page).tap()
  await expect(popover(page).locator(".chip-main")).toHaveText(["kettle", "teapot"])
})

test("Alt in the desktop selection menu opens the same ready field", async ({ browser, server }) => {
  const context = await browser.newContext({ baseURL: server.url, viewport: { width: 1000, height: 800 }, reducedMotion: "reduce" })
  const page = await context.newPage()
  await signIn(page, "desk@example.com")
  await openList(page)
  await openPost(page, "Welcome to PocketPress")
  await select(page, "kettle")
  await page.getByRole("button", { name: "Alt selection" }).click()
  await expect(field(page)).toBeFocused()
  await page.keyboard.type("teapot")
  await page.keyboard.press("Enter")
  await expect(popover(page).locator(".chip-main")).toHaveText(["kettle", "teapot"])
  await context.close()
})
