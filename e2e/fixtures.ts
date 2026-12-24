import { test as base, devices, expect, type Page } from "@playwright/test"
import { TestServer } from "./server.ts"

export { expect }

export interface Device extends Page {}

/**
 * Errors the browser logs for requests the app expects to fail: not signed in yet (401),
 * missing posts (404) and dropped connections in offline tests. The theme and preview frames are
 * sandboxed on purpose, and some browser versions log it when the test runner probes them.
 */
const expectedNoise = /status of 40[14]|Failed to fetch|ERR_INTERNET_DISCONNECTED|ERR_FAILED|ERR_CONNECTION_REFUSED|net::|Blocked script execution in 'about:srcdoc'/

const allowed: Array<RegExp> = []

export const test = base.extend<{
  server: TestServer
  /**
   * A fresh phone with its own storage, signed in as `email` (default writer@example.com) through
   * the real magic-link flow. Pass `null` for a phone that isn't signed in.
   */
  device: (email?: string | null) => Promise<Page>
  errors: Array<string>
  /** Let this test log console errors matching `pattern` (e.g. a 400 it provokes on purpose). */
  allowErrors: (pattern: RegExp) => void
}>({
  server: async ({}, use, info) => {
    const server = await TestServer.start()
    await use(server)
    await server.stop()
    if (info.status !== info.expectedStatus) await info.attach("server.log", { body: server.log })
  },
  errors: async ({}, use) => {
    const errors: Array<string> = []
    await use(errors)
    expect(errors.filter((e) => !allowed.some((re) => re.test(e))), "page errors").toEqual([])
    allowed.length = 0
  },
  allowErrors: async ({}, use) => {
    await use((pattern) => void allowed.push(pattern))
  },
  device: async ({ browser, server, errors }, use) => {
    const contexts: Array<Awaited<ReturnType<typeof browser.newContext>>> = []
    await use(async (email = DEFAULT_EMAIL) => {
      const { defaultBrowserType: _, ...phone } = devices["iPhone 14"]
      // Reduced motion: screen transitions are off, so taps and swipes never land on a mid-slide screen (transitions.spec.ts turns them back on).
      const context = await browser.newContext({ ...phone, baseURL: server.url, reducedMotion: "reduce" })
      contexts.push(context)
      const page = await context.newPage()
      page.on("pageerror", (e) => errors.push(String(e)))
      page.on("console", (m) => {
        if (m.type() === "error" && !expectedNoise.test(m.text())) errors.push(m.text())
      })
      if (email !== null) await signIn(page, email)
      return page
    })
    for (const c of contexts) await c.close()
  }
})

export const DEFAULT_EMAIL = "writer@example.com"

/** Sign in through the UI, using the link the test-mode server shows instead of emailing. */
export const signIn = async (page: Page, email: string) => {
  await page.goto("/")
  await page.getByLabel("Email").fill(email)
  await page.getByRole("button", { name: "Send sign-in link" }).click()
  await page.getByRole("link", { name: "Open sign-in link" }).click()
  await expect(page.locator(".account-email")).toHaveText(`Signed in as ${email}`)
}

/** Open the posts list and wait until it has talked to the server. */
export const openList = async (page: Page) => {
  await page.goto("/")
  await page.locator(".posts-list, .posts-empty").first().waitFor()
  await expect(page.locator(".topbar .sync-dot")).toHaveClass(/is-online/)
}

/** Open a post from the list by its title and wait for the first sync. */
export const openPost = async (page: Page, title: string | RegExp) => {
  await page.locator(".post-open", { hasText: title }).click()
  await page.locator(".pp-block").first().waitFor()
  await expect(page.locator(".topbar .sync-dot")).toHaveClass(/is-online/)
}

export const backToList = async (page: Page) => {
  await page.getByRole("button", { name: "‹ Posts" }).click()
  await page.locator(".posts-list, .posts-empty").first().waitFor()
}

export const block = (page: Page, id: string) => page.locator(`.pp-block[data-block-id="${id}"]`)
/** The count at the end of a block with versions ("2/3"); its accessible name says which version that is. */
export const versionCount = (page: Page, id: string) => block(page, id).locator(".pp-count")
export const blockText = (page: Page, id: string) => block(page, id).locator(".pp-content").innerText()

/** Put the caret at the end of a block and type. */
export const typeAtEnd = async (page: Page, id: string, text: string) => {
  const sel = `.pp-block[data-block-id="${id}"] .pp-content`
  await page.locator(sel).click()
  await page.evaluate((sel) => {
    const el = document.querySelector(sel)!
    const r = document.createRange()
    r.selectNodeContents(el)
    r.collapse(false)
    const s = getSelection()!
    s.removeAllRanges()
    s.addRange(r)
  }, sel)
  await page.keyboard.type(text)
}

/** A horizontal (or diagonal) touch drag across a block, through real touch events. */
export const swipe = async (page: Page, id: string, dx: number, dy = 0) => {
  const box = (await block(page, id).boundingBox())!
  const cdp = await page.context().newCDPSession(page)
  const x = box.x + box.width * 0.7
  const y = box.y + 20
  const steps = 8
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] })
  for (let i = 1; i <= steps; i++) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + (dx * i) / steps, y: y + (dy * i) / steps }] })
    await page.waitForTimeout(16)
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
  await cdp.detach()
}

/** A horizontal touch drag across any element, through real touch events. */
export const swipeElement = async (page: Page, target: import("@playwright/test").Locator, dx: number) => {
  const box = (await target.boundingBox())!
  const cdp = await page.context().newCDPSession(page)
  const x = box.x + box.width * 0.7
  const y = box.y + box.height / 2
  const steps = 8
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] })
  for (let i = 1; i <= steps; i++) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + (dx * i) / steps, y }] })
    await page.waitForTimeout(16)
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
  await cdp.detach()
}

/** The phone's session cookie, for checking the server directly with `server.api`. */
export const sessionCookie = async (page: Page) => {
  const c = (await page.context().cookies()).find((x) => x.name === "pp_session")
  if (!c) throw new Error("not signed in")
  return `pp_session=${c.value}`
}

/** Call the server's API as the account signed in on this phone. */
export const apiAs = (server: TestServer, page: Page) =>
  async <T = unknown>(path: string, init: RequestInit = {}) =>
    server.api<T>(path, { ...init, headers: { ...init.headers as Record<string, string>, cookie: await sessionCookie(page) } })

/** Answer the app's confirmation sheet (it replaces `window.confirm`). */
export const confirmSheet = async (page: Page, answer: string | "Cancel") => {
  const sheet = page.locator(".sheet-root.is-open .confirm-actions")
  await expect(sheet).toBeVisible()
  await sheet.getByRole("button", { name: answer, exact: true }).click()
  await expect(page.locator(".confirm-actions")).toBeHidden()
}

/** A block's versions sheet, by way of the toolbar: there whichever mark the writer chose. */
export const openVersions = async (page: Page, blockId: string) => {
  await block(page, blockId).locator(".pp-content").tap()
  await page.getByRole("button", { name: "Versions", exact: true }).tap()
}
