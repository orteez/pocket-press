import type { Locator, Page } from "@playwright/test"
import { block, expect, openList, openPost, openVersions, test } from "./fixtures.ts"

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

const darkPhone = async (device: () => Promise<Page>) => {
  const page = await device()
  await page.emulateMedia({ colorScheme: "dark" })
  return page
}

/**
 * Every text, field value and placeholder under `root` that's under 4.5:1 against what's painted
 * behind it. Disabled controls are exempt, as they are in WCAG.
 */
const faintText = (root: Locator) =>
  root.evaluate((root) => {
    const canvas = document.createElement("canvas")
    canvas.width = canvas.height = 1
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!
    const paint = (layers: ReadonlyArray<readonly [string, number]>) => {
      ctx.clearRect(0, 0, 1, 1)
      for (const [colour, alpha] of layers) {
        ctx.globalAlpha = alpha
        ctx.fillStyle = colour
        ctx.fillRect(0, 0, 1, 1)
      }
      return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3)
    }
    const luminance = (rgb: ReadonlyArray<number>) =>
      rgb.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0)
    const found: Array<string> = []
    let checked = 0
    const check = (el: Element, colour: string, text: string) => {
      if (el.closest(":disabled") || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return
      const behind: Array<readonly [string, number]> = []
      let opacity = 1
      for (let e: Element | null = el; e; e = e.parentElement) {
        behind.unshift([getComputedStyle(e).backgroundColor, 1])
        opacity *= Number(getComputedStyle(e).opacity)
      }
      const [dim, bright] = [luminance(paint(behind)), luminance(paint([...behind, [colour, opacity]]))].sort((a, b) => a - b)
      const ratio = (bright! + 0.05) / (dim! + 0.05)
      checked++
      if (ratio < 4.5) found.push(`${ratio.toFixed(2)} ${el.tagName.toLowerCase()}.${el.className} "${text.slice(0, 30)}"`)
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const text = walker.currentNode.textContent!.trim()
      const el = walker.currentNode.parentElement!
      if (text && !el.closest(".sr-only")) check(el, getComputedStyle(el).color, text)
    }
    for (const el of root.querySelectorAll<HTMLInputElement>("input:not([type=file], [type=checkbox], [type=radio], [type=color]), textarea")) {
      if (el.value) check(el, getComputedStyle(el).color, el.value)
      else if (el.placeholder) check(el, getComputedStyle(el, "::placeholder").color, el.placeholder)
    }
    return { checked, found }
  })

/** Waits out fades (the sheet, the arrows), then holds the screen to 4.5:1. */
const expectReadable = async (root: Locator) => {
  await expect.poll(() => root.evaluate((el) => el.getAnimations({ subtree: true }).filter((a) => a.playState === "running" && a.effect?.getTiming().iterations !== Infinity).length)).toBe(0)
  const { checked, found } = await faintText(root)
  expect(found).toEqual([])
  expect(checked, "text was found to check").toBeGreaterThan(3)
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

test("in the dark, a writer can read the list, the editor and the versions of a block", async ({ device }) => {
  const a = await darkPhone(device)
  await openList(a)
  await expectReadable(a.locator("body"))

  await openPost(a, "Welcome")
  await block(a, "b_intro").locator(".pp-content").tap()
  await expect(block(a, "b_intro").locator(".pp-nav").first()).toBeVisible()
  await expectReadable(a.locator("body"))

  await openVersions(a, "b_intro")
  const sheet = a.locator(".sheet-root.is-open .sheet")
  // The sample rewrites are plain until asked, and it's the marks that need reading here.
  await sheet.getByRole("button", { name: "Show changes" }).tap()
  await expect(sheet.locator(".variant-diff-toggle")).toHaveAttribute("aria-pressed", "true")
  await expect(sheet.locator("del.diff-del").first()).toBeVisible()
  await expect(sheet.locator("ins.diff-add").first()).toBeVisible()
  await expectReadable(sheet)
})

test("in the dark, a writer can read the publish sheet with its options open", async ({ device }) => {
  const a = await darkPhone(device)
  await openList(a)
  await openPost(a, "Welcome")
  await a.locator(".topbar").getByRole("button", { name: "Publish" }).tap()
  const sheet = a.locator(".sheet-root.is-open .sheet")
  await sheet.getByRole("button", { name: "Create blog" }).tap()
  await sheet.getByRole("button", { name: /^Options/ }).tap()
  await expect(sheet.getByRole("radiogroup", { name: "Theme" })).toBeVisible()
  await expectReadable(sheet)
})

test("in the dark, a writer can read Settings", async ({ device }) => {
  const a = await darkPhone(device)
  await a.goto("/?view=settings")
  await expect(a.getByRole("radiogroup", { name: "Version mark" })).toBeVisible()
  await expectReadable(a.locator("body"))
})
