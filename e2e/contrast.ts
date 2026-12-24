import type { Locator } from "@playwright/test"
import { expect } from "./fixtures.ts"

/**
 * Every text, field value and placeholder under `root` that's under 4.5:1 against what's painted
 * behind it. Disabled controls are exempt, as they are in WCAG.
 */
export const faintText = (root: Locator) =>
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
    for (const el of root.querySelectorAll(".pp-block.is-empty")) {
      check(el, getComputedStyle(el, "::before").color, el.getAttribute("data-placeholder")!)
    }
    for (const el of root.querySelectorAll<HTMLInputElement>("input:not([type=file], [type=checkbox], [type=radio], [type=color]), textarea")) {
      if (el.value) check(el, getComputedStyle(el).color, el.value)
      else if (el.placeholder) check(el, getComputedStyle(el, "::placeholder").color, el.placeholder)
    }
    return { checked, found }
  })

/** Waits out fades (the sheet, the arrows), then holds the screen to 4.5:1. */
export const expectReadable = async (root: Locator, atLeast = 3) => {
  await expect.poll(() => root.evaluate((el) => el.getAnimations({ subtree: true }).filter((a) => a.playState === "running" && a.effect?.getTiming().iterations !== Infinity).length)).toBe(0)
  const { checked, found } = await faintText(root)
  expect(found, "text under 4.5:1").toEqual([])
  expect(checked, "text was found to check").toBeGreaterThanOrEqual(atLeast)
}
