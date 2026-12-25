import type { Page } from "@playwright/test"
import { THEME_LIST } from "../packages/renderer/src/themes.ts"
import { expect, openList, openPost, test } from "./fixtures.ts"

/** Where the text column sits: its left edge and width, and the width of the page around it. */
const column = (body: import("@playwright/test").Locator) =>
  body.evaluate((el) => {
    const wrap = el.querySelector("article")!.getBoundingClientRect()
    return { page: el.ownerDocument.documentElement.clientWidth, left: wrap.left, width: wrap.width }
  })

const settled = async (page: Page) =>
  expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running").length)).toBe(0)

for (const size of [{ width: 320, height: 568 }, { width: 390, height: 844 }]) {
  test(`the preview's text column is the published page's at ${size.width}px, in every theme`, async ({ device }) => {
    const writer = await device()
    await writer.setViewportSize(size)
    await openList(writer)
    await openPost(writer, "Welcome")
    await writer.locator(".topbar").getByRole("button", { name: "Publish" }).tap()
    const sheet = writer.getByRole("dialog", { name: "Publish" })
    await sheet.getByLabel("Blog name").fill("Slow Notes")
    await sheet.getByLabel("Address").fill("amy")
    await sheet.getByRole("button", { name: "Create blog" }).tap()
    await sheet.getByRole("button", { name: "Publish", exact: true }).tap()
    await expect(sheet.locator(".publish-status")).toContainText("It's live on Slow Notes")
    await writer.keyboard.press("Escape")
    await writer.getByRole("button", { name: "Preview" }).tap()

    const reader = await device(null)
    await reader.setViewportSize(size)
    await reader.goto("/@amy/welcome-to-pocketpress")
    await settled(writer)

    // The themes share their gutters and differ only in type, so one published page stands for all.
    const published = await column(reader.locator("body"))
    for (const theme of THEME_LIST) {
      await writer.getByRole("radio", { name: theme.name }).tap()
      const frame = writer.frameLocator(".preview-frame")
      await expect.poll(async () => column(frame.locator("body")), theme.name).toEqual(published)
    }
  })
}
