import { test as base, devices, expect, type Page } from "@playwright/test"
import { TestServer } from "./server.ts"

export { expect }

export interface Device extends Page {}

/** Errors the app may log on purpose: missing posts (404) and dropped connections in offline tests. */
const expectedNoise = /status of 404|Failed to fetch|ERR_INTERNET_DISCONNECTED|ERR_FAILED|ERR_CONNECTION_REFUSED|net::/

export const test = base.extend<{
  server: TestServer
  /** A fresh phone with its own storage, like a second device signed in to the same server. */
  device: () => Promise<Page>
  errors: Array<string>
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
    expect(errors, "page errors").toEqual([])
  },
  device: async ({ browser, server, errors }, use) => {
    const contexts: Array<Awaited<ReturnType<typeof browser.newContext>>> = []
    await use(async () => {
      const { defaultBrowserType: _, ...phone } = devices["iPhone 14"]
      const context = await browser.newContext({ ...phone, baseURL: server.url })
      contexts.push(context)
      const page = await context.newPage()
      page.on("pageerror", (e) => errors.push(String(e)))
      page.on("console", (m) => {
        if (m.type() === "error" && !expectedNoise.test(m.text())) errors.push(m.text())
      })
      return page
    })
    for (const c of contexts) await c.close()
  }
})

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
