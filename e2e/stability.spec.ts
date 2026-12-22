import { devices, expect, test as base, type Browser, type Page } from "@playwright/test"
import { DEFAULT_EMAIL, openList, test } from "./fixtures.ts"
import { largestStep, shifted, trackShifts, watchStep } from "./shifts.ts"
import { TestServer } from "./server.ts"

const SETTLE = 0.001

const delayed = (page: Page, path: string, ms: number) =>
  page.route(`**/api/${path}`, async (route) => {
    await new Promise((r) => setTimeout(r, ms))
    await route.fallback()
  })

const phone = async (browser: Browser, server: TestServer, width?: number) => {
  const { defaultBrowserType: _, ...d } = devices["iPhone 14"]
  const context = await browser.newContext({ ...d, baseURL: server.url, ...(width ? { viewport: { width, height: 700 } } : {}) })
  return { context, page: await context.newPage() }
}

const withGoogle = base.extend<{ google: TestServer }>({
  google: async ({}, use) => {
    const server = await TestServer.start({ GOOGLE_CLIENT_ID: "c", GOOGLE_CLIENT_SECRET: "s", GOOGLE_ISSUER: "http://127.0.0.1:1", PUBLIC_URL: "$URL" })
    await use(server)
    await server.stop()
  }
})

withGoogle("sign-in: provider buttons arriving late move nothing, and a returning visitor sees no pop", async ({ browser, google }) => {
  const { context, page } = await phone(browser, google)
  await trackShifts(page)
  await delayed(page, "status", 500)
  await page.goto("/")
  await expect(page.getByRole("link", { name: "Continue with Google" })).toBeVisible()
  await page.waitForTimeout(400)
  expect(await shifted(page), "first visit").toBeLessThan(SETTLE)
  // Second visit: the answer is remembered, so the buttons are there at once.
  await page.reload()
  await expect(page.getByRole("link", { name: "Continue with Google" })).toBeVisible({ timeout: 300 })
  await page.waitForTimeout(700)
  expect(await shifted(page), "returning visit").toBeLessThan(SETTLE)
  await context.close()
})

const invited = base.extend<{ invite: TestServer }>({
  invite: async ({}, use) => {
    const server = await TestServer.start({ ADMIN_EMAILS: "boss@example.com" })
    await use(server)
    await server.stop()
  }
})

invited("account page: the Invites row for an admin shifts nothing while the admin check is slow", async ({ browser, invite }) => {
  const { context, page } = await phone(browser, invite)
  await page.goto("/")
  await page.getByLabel("Email").fill("boss@example.com")
  await page.getByRole("button", { name: "Send sign-in link" }).click()
  await page.getByRole("link", { name: "Open sign-in link" }).click()
  await expect(page.locator(".account-email")).toBeVisible()
  // The app asked the server once it was up and remembered the answer.
  await expect.poll(() => page.evaluate(() => localStorage.getItem("pp.boss@example.com.admin"))).toBe("1")
  await trackShifts(page)
  await delayed(page, "admin/**", 400)
  await page.goto("/?view=account")
  await expect(page.getByRole("button", { name: /^Invites/ })).toBeVisible()
  await page.waitForTimeout(300)
  expect(await shifted(page)).toBeLessThan(SETTLE)
  await context.close()
})

test("account page for a non-admin shifts nothing while the admin check is slow", async ({ device }) => {
  const page = await device()
  await trackShifts(page)
  await delayed(page, "admin/**", 400)
  await page.goto("/?view=account")
  await expect(page.locator(".stat-value").first()).toBeVisible()
  await page.waitForTimeout(700)
  expect(await shifted(page)).toBeLessThan(SETTLE)
})

test("cold start signed in: the list appears without anything moving", async ({ device }) => {
  const page = await device()
  await openList(page)
  await trackShifts(page)
  await page.reload()
  await expect(page.locator(".post-title").first()).toBeVisible()
  await page.waitForTimeout(500)
  expect(await shifted(page)).toBeLessThan(SETTLE)
})

test("the sync banner slides in and out instead of snapping the page", async ({ device }) => {
  const page = await device()
  await page.emulateMedia({ reducedMotion: "no-preference" }) // phones in tests ask for reduced motion, which turns the slide off
  await openList(page)
  // Reload with the server out of reach. Requests fail only once we're watching, so the offline
  // banner always arrives after the list is up.
  let fail = () => {}
  const watching = new Promise<void>((resolve) => (fail = resolve))
  await page.route("**/api/**", async (r) => {
    await watching
    await r.abort()
  })
  await page.reload()
  const heading = page.locator(".posts h1")
  await heading.waitFor()
  const before = (await heading.boundingBox())!.y
  await watchStep(page, ".posts h1")
  fail()
  await expect(page.locator(".banner")).toContainText("Can't reach the server")
  await expect.poll(async () => (await heading.boundingBox())!.y - before, "the banner pushed the list down").toBeGreaterThan(20)
  await page.waitForTimeout(400)
  expect(await largestStep(page), "banner in").toBeLessThan(8)
  await page.unroute("**/api/**")
  await page.evaluate(() => window.dispatchEvent(new Event("online")))
  await expect(page.locator(".banner-wrap.is-open")).toHaveCount(1) // test mode banner replaces it
})

test("reduced motion: the sheet still opens and closes", async ({ device }) => {
  const page = await device()
  await page.emulateMedia({ reducedMotion: "reduce" })
  await openList(page)
  await page.locator(".post-open").first().click()
  await page.locator(".pp-block").first().waitFor()
  const dur = await page.evaluate(() => getComputedStyle(document.querySelector(".sheet")!).transitionDuration)
  expect(parseFloat(dur)).toBeLessThan(0.05)
  await page.getByRole("button", { name: "Publish" }).tap()
  await expect(page.getByRole("dialog", { name: "Publish" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.locator(".sheet-root.is-open")).toHaveCount(0)
})

test("320px wide with big text: nothing clips sideways on the screens", async ({ browser, server }) => {
  const { context, page } = await phone(browser, server, 320)
  await page.goto("/")
  await page.getByLabel("Email").fill(DEFAULT_EMAIL)
  const wide = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(await wide(), "sign in").toBeLessThanOrEqual(0)
  await page.getByRole("button", { name: "Send sign-in link" }).click()
  await page.getByRole("link", { name: "Open sign-in link" }).click()
  await page.locator(".posts-list").waitFor()
  await page.addStyleTag({ content: "html { font-size: 24px !important } * { font-family: 'DejaVu Sans', sans-serif !important }" })
  expect(await wide(), "list").toBeLessThanOrEqual(0)
  await page.goto("/?view=account")
  await page.locator(".menu-list").waitFor()
  await page.addStyleTag({ content: "html { font-size: 24px !important } * { font-family: 'DejaVu Sans', sans-serif !important }" })
  expect(await wide(), "account").toBeLessThanOrEqual(0)
  await context.close()
})

test("back from a post lands where you were, in the same view, with no empty flash", async ({ device }) => {
  const page = await device()
  await openList(page)
  for (let i = 1; i <= 9; i++) {
    await page.getByRole("button", { name: "+ New post" }).click()
    await page.locator(".title-input").fill(`Note ${i}`)
    await page.locator(".title-input").press("Enter")
    await page.keyboard.type(`Body ${i}`)
    await page.getByRole("button", { name: "‹ Posts" }).click()
    await page.locator(".posts-list").waitFor()
  }
  // Archive one (the swipe's button is there for screen readers), then look at the archive.
  await page.getByRole("button", { name: "Archive Note 1", exact: true }).dispatchEvent("click")
  await page.getByRole("button", { name: /^Archived \(1\)/ }).click()
  await expect(page.locator(".posts h1")).toHaveText("Archived")
  await page.getByRole("button", { name: "‹ Posts" }).click()
  // Main list, scrolled down.
  await page.evaluate(() => window.scrollTo(0, 400))
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(300)
  const before = await page.evaluate(() => window.scrollY)
  await page.locator(".post-open", { hasText: "Note 3" }).click()
  await page.locator(".pp-block").first().waitFor()
  await watchStep(page, ".never") // keep a frame loop; also proves nothing throws
  await page.getByRole("button", { name: "‹ Posts" }).click()
  // The very first frame back already has rows (no blank list) at the old position.
  await expect(page.locator(".post-title").first()).toBeVisible()
  expect(await page.evaluate(() => window.scrollY)).toBe(before)
  // The archive view is remembered too.
  await page.getByRole("button", { name: /^Archived \(1\)/ }).click()
  await page.locator(".post-open", { hasText: "Note 1" }).click()
  await page.locator(".pp-block").first().waitFor()
  await page.goBack()
  await expect(page.locator(".posts h1")).toHaveText("Archived")
})

test("pressing Done twice in Capture leaves one history entry", async ({ device }) => {
  const page = await device()
  await openList(page)
  await page.goto("/?view=capture")
  await page.getByLabel("Fragment").fill("a thought")
  const length = await page.evaluate(() => history.length)
  await page.getByRole("button", { name: "Done" }).dblclick()
  await expect(page.getByRole("heading", { name: "Inbox" })).toBeVisible()
  expect(await page.evaluate(() => history.length)).toBe(length + 1)
})
