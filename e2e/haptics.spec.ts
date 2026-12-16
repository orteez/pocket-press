import { expect, openList, openPost, test } from "./fixtures.ts"

/** Make Chromium look like iOS Safari: no Vibration API, so the hidden switch path is used. */
const asIos = async (page: import("@playwright/test").Page) => {
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "vibrate", { value: undefined, configurable: true })
  })
}

test("the haptic switch appears on first use, is out of layout, and never takes focus or the selection", async ({ device }) => {
  const page = await device()
  await asIos(page)
  await page.emulateMedia({ reducedMotion: "no-preference" }) // haptics are off under reduced motion, which the shared device sets
  await openList(page)
  await openPost(page, "Welcome")
  const editor = page.locator(".pp-editor .ProseMirror")
  await editor.tap()
  expect(await page.locator("[data-haptic]").count()).toBe(0)

  // Select some text and note exactly where focus and the selection are.
  await page.evaluate(() => {
    const p = document.querySelector<HTMLElement>(".pp-editor .ProseMirror .pp-content")!
    const text = p.firstChild!
    const r = document.createRange()
    r.setStart(text, 0)
    r.setEnd(text, Math.min(4, (text.textContent ?? "").length))
    const s = getSelection()!
    s.removeAllRanges()
    s.addRange(r)
  })
  const probe = () => page.evaluate(() => ({
    active: document.activeElement?.className,
    sel: getSelection()?.toString(),
    scrollHeight: document.documentElement.scrollHeight,
    toolbar: JSON.stringify(document.querySelector(".toolbar, .tools, .editor-tools")?.getBoundingClientRect() ?? null),
    ownHeight: document.querySelector(".pp-editor")?.getBoundingClientRect().height
  }))
  const before = await probe()
  expect(before.active).toContain("ProseMirror")

  await page.getByRole("button", { name: "Italic" }).tap()
  await expect(page.locator("[data-haptic] input[switch]")).toHaveCount(1)
  const after = await probe()
  expect(after.active).toBe(before.active)
  expect(after.sel).toBe(before.sel)
  expect(after.scrollHeight).toBe(before.scrollHeight)
  expect(after.ownHeight).toBe(before.ownHeight)

  const el = await page.locator("[data-haptic]").evaluate((n) => {
    const cs = getComputedStyle(n)
    const b = n.getBoundingClientRect()
    return { position: cs.position, opacity: cs.opacity, w: b.width, h: b.height, aria: n.getAttribute("aria-hidden"), tab: (n.querySelector("input") as HTMLInputElement).tabIndex }
  })
  expect(el).toMatchObject({ position: "fixed", opacity: "0", w: 1, h: 1, aria: "true", tab: -1 })

  // Many ticks later, still the same single element, focus still in the editor.
  for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "Bold" }).tap()
  expect(await page.locator("[data-haptic]").count()).toBe(1)
  expect((await probe()).active).toBe(before.active)
})

test("haptics can be switched off in Settings and stay off", async ({ device }) => {
  const page = await device()
  await asIos(page)
  await openList(page)
  await page.locator(".account-email").click()
  await page.getByRole("button", { name: /^Settings/ }).click()
  const sw = page.getByRole("switch", { name: /Haptic feedback/ })
  await expect(sw).toBeChecked()
  await sw.uncheck()
  expect(await page.evaluate(() => localStorage.getItem("pp.haptics"))).toBe("0")
  await expect(page.locator("[data-haptic]")).toHaveCount(0)
})
