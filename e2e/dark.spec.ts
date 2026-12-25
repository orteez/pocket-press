import type { Page } from "@playwright/test"
import { expect, openList, openPost, test } from "./fixtures.ts"

const LIGHT = { css: "rgb(250, 248, 245)", bar: "#faf8f5" }
const DARK = { css: "rgb(23, 21, 19)", bar: "#171513" }

/** The colour the phone paints its status bar: the theme-color tag whose media query matches now. */
const barColour = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLMetaElement>("meta[name=theme-color]")].filter((m) => matchMedia(m.media).matches).map((m) => m.content))

const expectLook = async (page: Page, look: typeof LIGHT) => {
  await expect(page.locator("body")).toHaveCSS("background-color", look.css)
  expect(await barColour(page)).toEqual([look.bar])
}

test("on a phone set to dark, the app and its status bar are dark from the sign-in screen on", async ({ device }) => {
  const a = await device(null)
  await a.emulateMedia({ colorScheme: "dark" })
  await a.goto("/")
  await expect(a.getByLabel("Email")).toBeVisible()
  await expectLook(a, DARK)
})

test("when the phone switches to dark or back, the open post follows without a reload", async ({ device }) => {
  const a = await device()
  await openList(a)
  await openPost(a, "Welcome")
  await expectLook(a, LIGHT)
  await a.evaluate(() => { (window as { stayed?: boolean }).stayed = true })

  await a.emulateMedia({ colorScheme: "dark" })
  await expectLook(a, DARK)
  await a.emulateMedia({ colorScheme: "light" })
  await expectLook(a, LIGHT)
  expect(await a.evaluate(() => (window as { stayed?: boolean }).stayed)).toBe(true)
})
