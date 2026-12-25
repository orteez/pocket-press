import { devices, type Page } from "@playwright/test"
import { backToList, expect, openList, openPost, signIn, test } from "./fixtures.ts"
import { shifted, trackShifts } from "./shifts.ts"

const newPost = (page: Page) => page.getByRole("button", { name: "+ New post" })
const title = (page: Page) => page.getByLabel("Post title", { exact: true })
/** What has focus: a post's title, some other text field, or nothing that would raise a keyboard. */
const focused = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null
    if (el?.matches(".title-input")) return "title"
    return el?.matches("input, textarea, [contenteditable=true]") ? "other field" : "nothing"
  })

test("a new post opens with the title ready to type, and Enter moves on to the body", async ({ device }) => {
  const a = await device()
  await trackShifts(a)
  await openList(a)
  await newPost(a).tap()
  await expect(title(a)).toBeFocused()
  await a.keyboard.type("Tea notes")
  await a.keyboard.press("Enter")
  await a.keyboard.type("Steep for three minutes.")
  await expect(title(a)).toHaveValue("Tea notes")
  await expect(a.locator(".pp-block .pp-content")).toHaveText(["Steep for three minutes."])
  await expect(a.locator(".keyboard-hold")).toHaveCount(0)
  expect(await a.evaluate(() => window.scrollY)).toBe(0)
  expect(await shifted(a)).toBe(0)
})

test("the tap itself takes the keyboard, and what is typed while the editor loads lands in the title", async ({ browser, server }) => {
  // No service worker, so the editor's file can be held back.
  const context = await browser.newContext({ baseURL: server.url, serviceWorkers: "block", hasTouch: true, reducedMotion: "reduce" })
  const a = await context.newPage()
  let release = () => {}
  const held = new Promise<void>((done) => { release = done })
  await a.route(/\/assets\/EditorScreen[^/]*\.js$/, async (route) => {
    await held
    await route.continue()
  })
  await signIn(a, "writer@example.com")
  await openList(a)
  // iOS only raises the keyboard for a focus made before the tap's handlers return.
  await a.evaluate(() => window.addEventListener("click", () => {
    (window as unknown as { atTap: string }).atTap = document.activeElement?.tagName ?? ""
  }))
  await newPost(a).tap()
  expect(await a.evaluate(() => (window as unknown as { atTap: string }).atTap)).toBe("TEXTAREA")
  await a.keyboard.type("Early bird")
  release()
  await expect(title(a)).toBeFocused()
  await expect(title(a)).toHaveValue("Early bird")
  await backToList(a)
  await expect(a.locator(".post-title")).toHaveText(["Early bird", "Welcome to PocketPress"])
  await context.close()
})

test("opening an existing post, or coming back to one, leaves the keyboard down", async ({ device }) => {
  const a = await device()
  await openList(a)
  await openPost(a, "Welcome")
  expect(await focused(a)).toBe("nothing")
  await backToList(a)
  await newPost(a).tap()
  await expect(title(a)).toBeFocused()
  await a.keyboard.type("Kept")
  await backToList(a)
  await openPost(a, "Kept")
  expect(await focused(a)).toBe("nothing")
  await backToList(a)
  await a.goBack()
  await a.locator(".pp-block").first().waitFor()
  expect(await focused(a)).toBe("nothing")
})

test("a post started from the inbox opens for reading, with the keyboard down", async ({ device }) => {
  const a = await device()
  await openList(a)
  await a.goto("/?view=capture")
  await a.getByLabel("Fragment").fill("A thought about rain")
  await a.getByRole("button", { name: "Done" }).tap()
  await a.getByRole("checkbox").check()
  await a.getByRole("button", { name: /start a post/i }).tap()
  await expect(a.locator(".pp-block .pp-content")).toHaveText(["A thought about rain"])
  expect(await focused(a)).toBe("nothing")
})

// Android never sees the Enter key: the browser splits the block and the editor reads that back as one.
for (const [phone, ua] of [["an iPhone", "iPhone 14"], ["an Android phone", "Pixel 7"]] as const) {
  test(`on ${phone}, Enter on an empty quote line leaves the quote, ready for a list`, async ({ browser, server }) => {
    const { defaultBrowserType: _, ...device } = devices[ua]
    const context = await browser.newContext({ ...device, baseURL: server.url, reducedMotion: "reduce" })
    const a = await context.newPage()
    await signIn(a, "writer@example.com")
    await openList(a)
    await newPost(a).tap()
    await expect(title(a)).toBeFocused()
    await a.keyboard.type("Quoting")
    await a.keyboard.press("Enter")
    await a.keyboard.type("> Quoted")
    await a.keyboard.press("Enter")
    const blocks = a.locator(".pp-block")
    await expect(blocks).toHaveCount(2)
    await a.keyboard.press("Enter")
    await expect(blocks.nth(1)).toHaveAttribute("data-block-type", "paragraph")
    await a.keyboard.type("- one")
    await expect(blocks).toHaveCount(2)
    await expect(blocks.nth(0)).toHaveAttribute("data-block-type", "quote")
    await expect(blocks.nth(1)).toHaveAttribute("data-block-type", "list")
    await expect(a.locator(".pp-block .pp-content")).toHaveText(["Quoted", "•one"])
    await context.close()
  })
}

test("on an Android phone, Enter in the middle of a line splits it in two", async ({ browser, server }) => {
  const { defaultBrowserType: _, ...device } = devices["Pixel 7"]
  const context = await browser.newContext({ ...device, baseURL: server.url, reducedMotion: "reduce" })
  const a = await context.newPage()
  await signIn(a, "writer@example.com")
  await openList(a)
  await newPost(a).tap()
  await expect(title(a)).toBeFocused()
  await a.keyboard.type("Splitting")
  await a.keyboard.press("Enter")
  await a.keyboard.type("Onetwo")
  for (let i = 0; i < 3; i++) await a.keyboard.press("ArrowLeft")
  // The editor hears about a moved caret a task later, and only the browser's split reaches it next.
  await a.evaluate(() => new Promise((done) => requestAnimationFrame(done)))
  await a.keyboard.press("Enter")
  await a.keyboard.type("and ")
  await expect(a.locator(".pp-block .pp-content")).toHaveText(["One", "and two"])
  await expect(a.locator(".pp-content")).toHaveCount(2)
  await context.close()
})
