import type { Page } from "@playwright/test"
import { expectReadable } from "./contrast.ts"
import { backToList, block, expect, openList, openPost, openVersions, test } from "./fixtures.ts"

for (const scheme of ["light", "dark"] as const) {
  const phone = async (device: () => Promise<Page>) => {
    const page = await device()
    await page.emulateMedia({ colorScheme: scheme })
    return page
  }

  test(`in ${scheme}, a writer can read the list, the editor and the versions of a block`, async ({ device }) => {
    const a = await phone(device)
    await openList(a)
    await expectReadable(a.locator("body"))

    await openPost(a, "Welcome")
    await block(a, "b_intro").locator(".pp-content").tap()
    await expect(block(a, "b_intro").locator(".pp-nav").first()).toBeVisible()
    await expectReadable(a.locator("body"))

    await openVersions(a, "b_intro")
    const sheet = a.locator(".sheet-root.is-open .sheet")
    await expect(sheet.locator(".variant-current")).toBeVisible()
    // The sample rewrites are plain until asked, and it's the marks that need reading here.
    await sheet.getByRole("button", { name: "Show changes" }).tap()
    await expect(sheet.locator(".variant-diff-toggle")).toHaveAttribute("aria-pressed", "true")
    await expect(sheet.locator("del.diff-del").first()).toBeVisible()
    await expect(sheet.locator("ins.diff-add").first()).toBeVisible()
    await expectReadable(sheet)
  })

  test(`in ${scheme}, a writer can read a new post's placeholders, the block picker and inline code`, async ({ device }) => {
    const a = await phone(device)
    await openList(a)
    await a.getByRole("button", { name: "+ New post" }).tap()
    const empty = a.locator(".pp-block.is-empty")
    await expect(empty).toBeVisible()
    await expectReadable(a.locator(".editor-scroll"))

    await empty.locator(".pp-content").tap()
    await a.keyboard.type("Run `pnpm dev` first")
    await expect(a.locator(".pp-content code")).toHaveText("pnpm dev")
    await expectReadable(a.locator(".editor-scroll"), 2)

    // A quote's text is muted, and its code has a tint of its own on top.
    await a.keyboard.press("Enter")
    await a.keyboard.type("> Then `pnpm test`")
    await expect(a.locator('.pp-block[data-block-type="quote"] code')).toHaveText("pnpm test")
    await expectReadable(a.locator(".editor-scroll"), 2)

    await a.getByRole("button", { name: "Change block type" }).tap()
    const picker = a.locator(".block-picker")
    await expect(picker.locator(".block-picker-hint").first()).toBeVisible()
    await expectReadable(picker)
    // The hint sits on a tinted row under a mouse too.
    await picker.locator(".block-picker-item:not(.is-active)").first().hover()
    await expectReadable(picker)

    // Tags show in the list too, under the post's excerpt.
    await a.getByRole("button", { name: "Change block type" }).tap()
    await a.getByLabel("Add a tag").fill("notes")
    await a.getByLabel("Add a tag").press("Enter")
    // Not a reload: that can cut off the tag's save on a slow machine.
    await backToList(a)
    await expect(a.locator(".post-tags").first()).toHaveText("#notes")
    await expectReadable(a.locator("body"))
  })

  test(`in ${scheme}, a writer can read the jotting box and the Assistants screen`, async ({ device }) => {
    const a = await phone(device)
    await a.goto("/?view=capture")
    await expect(a.locator(".capture-box")).toBeVisible()
    await expectReadable(a.locator("body"), 2)
    await a.goto("/?view=assistants")
    await expect(a.locator(".assistants code").first()).toBeVisible()
    await expectReadable(a.locator("body"))
  })

  test(`in ${scheme}, a writer can read the publish sheet with its options open`, async ({ device }) => {
    const a = await phone(device)
    await openList(a)
    await openPost(a, "Welcome")
    await a.locator(".topbar").getByRole("button", { name: "Publish" }).tap()
    const sheet = a.locator(".sheet-root.is-open .sheet")
    await sheet.getByRole("button", { name: "Create blog" }).tap()
    await sheet.getByRole("button", { name: /^Options/ }).tap()
    await expect(sheet.getByRole("radiogroup", { name: "Theme" })).toBeVisible()
    await expectReadable(sheet)
  })

  test(`in ${scheme}, a writer can read Settings`, async ({ device }) => {
    const a = await phone(device)
    await a.goto("/?view=settings")
    await expect(a.getByRole("radiogroup", { name: "Version mark" })).toBeVisible()
    await expectReadable(a.locator("body"))
  })
}
