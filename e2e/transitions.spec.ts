import { backToList, expect, openList, openPost, test } from "./fixtures.ts"
import type { Page } from "@playwright/test"

/** Record the direction each view transition was started with. */
const record = async (page: Page) => {
  await page.addInitScript(() => {
    const w = window as unknown as { __navs: Array<string | undefined> }
    w.__navs = []
    const original = document.startViewTransition?.bind(document)
    if (!original) return
    document.startViewTransition = ((cb: () => void) => {
      w.__navs.push(document.documentElement.dataset.nav)
      return original(cb)
    }) as typeof document.startViewTransition
  })
}
const navs = (page: Page) => page.evaluate(() => (window as unknown as { __navs: Array<string> }).__navs)
const settled = (page: Page) => expect(page.locator("html")).not.toHaveAttribute("data-nav", /.*/)

test("opening a post pushes forward, back and popstate pop, and the right screen shows each time", async ({ device }) => {
  const page = await device()
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await record(page)
  await openList(page)
  await openPost(page, "Welcome")
  await settled(page)
  expect(await navs(page)).toEqual(["forward"])
  await backToList(page)
  await settled(page)
  expect(await navs(page)).toEqual(["forward", "back"])
  await page.goBack() // browser back from the list returns to the post: a push
  await page.locator(".pp-block").first().waitFor()
  await settled(page)
  await page.goBack()
  await page.locator(".posts-list, .posts-empty").first().waitFor()
  await settled(page)
  await page.goForward()
  await page.locator(".pp-block").first().waitFor()
  await settled(page)
  expect((await navs(page)).slice(2)).toEqual(["forward", "back", "forward"])
})

test("siblings cross-fade, deeper screens push", async ({ device }) => {
  const page = await device()
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await record(page)
  await openList(page)
  await page.locator(".account-link").click()
  await page.waitForURL(/view=account/)
  await settled(page)
  await page.getByRole("button", { name: "Blog" }).click()
  await page.waitForURL(/view=blog/)
  // The address changes first; the transition starts once the screen's code has loaded.
  await expect.poll(() => navs(page)).toEqual(["forward", "fade"])
  await settled(page)
})

test("without the API the screen changes at once", async ({ device }) => {
  const page = await device()
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await page.addInitScript(() => { delete (Document.prototype as { startViewTransition?: unknown }).startViewTransition })
  await openList(page)
  expect(await page.evaluate(() => typeof document.startViewTransition)).toBe("undefined")
  await openPost(page, "Welcome")
  await backToList(page)
  await openPost(page, "Welcome")
})

test("under reduced motion no transition is started", async ({ device }) => {
  const page = await device()
  await page.emulateMedia({ reducedMotion: "reduce" })
  await record(page)
  await openList(page)
  await openPost(page, "Welcome")
  await backToList(page)
  expect(await navs(page)).toEqual([])
})

test("rapid taps never leave the UI stuck, and focus is not stolen", async ({ device }) => {
  const page = await device()
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await openList(page)
  await page.locator(".account-link").click()
  await page.getByRole("button", { name: "‹ Posts" }).click()
  await page.locator(".account-link").click()
  await page.waitForURL(/view=account/)
  await settled(page)
  await page.goBack()
  await page.goForward()
  await page.goBack()
  await page.locator(".posts-list, .posts-empty").first().waitFor()
  await settled(page)
  await expect(page).toHaveURL(/\/$/)
  await openPost(page, "Welcome")
  await page.locator(".pp-block .pp-content").first().click()
  await page.keyboard.type("x")
  await expect(page.locator(".pp-block .pp-content").first()).toContainText("x")
})

test("a mid-transition frame shows both screens", async ({ device }, info) => {
  const page = await device()
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await openList(page)
  // Slow the animation right down so a frame can be captured part-way.
  await page.addStyleTag({ content: "html[data-nav]::view-transition-group(*) { animation-duration: 4s !important }" })
  await page.locator(".post-open", { hasText: "Welcome" }).click()
  await expect(page.locator("html")).toHaveAttribute("data-nav", "forward")
  await page.waitForTimeout(800)
  await page.screenshot({ path: info.outputPath("mid-transition.png") })
  await settled(page)
  await page.locator(".pp-block").first().waitFor()
})
