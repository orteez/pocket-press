import { apiAs, block, blockText, expect, openList, openPost, swipe, test, typeAtEnd } from "./fixtures.ts"


const openDemo = async (device: () => Promise<import("@playwright/test").Page>) => {
  const page = await device()
  await openList(page)
  await openPost(page, "Welcome to PocketPress")
  return page
}

test("swiping a block flips between its versions", async ({ device }) => {
  const page = await openDemo(device)
  const label = block(page, "b_intro").locator(".pp-label-text")
  await expect(label).toHaveText("Original")
  expect(await blockText(page, "b_intro")).toMatch(/^I used to treat mornings/)

  await swipe(page, "b_intro", -200)
  await expect(label).toHaveText("Mine 2")
  expect(await blockText(page, "b_intro")).toMatch(/^For years my mornings/)

  await swipe(page, "b_intro", -200)
  await expect(label).toHaveText("AI · tighten")
  await swipe(page, "b_intro", 200)
  await expect(label).toHaveText("Mine 2")
})

test("vertical and short drags don't flip", async ({ device }) => {
  const page = await openDemo(device)
  const before = await blockText(page, "b_intro")
  await swipe(page, "b_intro", -30, 120)
  await swipe(page, "b_intro", -40)
  await page.waitForTimeout(400)
  expect(await blockText(page, "b_intro")).toBe(before)
})

test("tapping a dotted phrase picks an alternative", async ({ device }) => {
  const page = await openDemo(device)
  await block(page, "b_alt").locator(".pp-alt").first().tap()
  const sheet = page.locator(".sheet-root.is-open")
  await expect(sheet.locator(".chip-main")).toHaveText(["slowly", "on its own terms", "unhurried"])
  await sheet.locator(".chip-main", { hasText: "unhurried" }).tap()
  await expect(block(page, "b_alt").locator(".pp-content")).toContainText("let the day arrive unhurried.")
})

test("picking a version resolves a sync conflict", async ({ device }) => {
  const page = await openDemo(device)
  await expect(block(page, "b_conflict")).toHaveClass(/pp-conflict/)
  await block(page, "b_conflict").locator(".pp-pager").tap()
  await page.locator(".sheet-root.is-open .variant-pick").nth(1).tap()
  await expect(block(page, "b_conflict")).not.toHaveClass(/pp-conflict/)
  expect(await blockText(page, "b_conflict")).toBe("And this version on my phone, at the same time.")
})

test("choices survive a reload and reach the server", async ({ device, server }) => {
  const page = await openDemo(device)
  const api = apiAs(server, page)
  await swipe(page, "b_intro", -200)
  await expect(block(page, "b_intro").locator(".pp-label-text")).toHaveText("Mine 2")
  const postId = new URL(page.url()).searchParams.get("post")!
  await expect.poll(async () => {
    const { body } = await api<{ blocks: Array<{ id: string; activeId: string }> }>(`/posts/${postId}`)
    return body.blocks.find((b) => b.id === "b_intro")?.activeId
  }).toBe("v_i2")
  await page.reload()
  await expect(block(page, "b_intro").locator(".pp-label-text")).toHaveText("Mine 2")
})

test("Alt turns a selection into a phrase with alternatives", async ({ device }) => {
  const page = await openDemo(device)
  const content = block(page, "b_quote").locator(".pp-content")
  await content.click()
  await page.evaluate(() => {
    const el = document.querySelector('.pp-block[data-block-id="b_quote"] .pp-content')!
    const text = el.firstChild!.firstChild ?? el.firstChild!
    const i = text.textContent!.indexOf("kettle")
    const r = document.createRange()
    r.setStart(text, i)
    r.setEnd(text, i + "kettle".length)
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(r)
  })
  await page.getByRole("button", { name: "Alt", exact: true }).click()
  const alt = block(page, "b_quote").locator(".pp-alt")
  await expect(alt).toHaveText("kettle")
  await alt.tap()
  await expect(page.locator(".sheet-root.is-open .chip-main")).toHaveText(["kettle"])
})

test("+ Version adds a version and stops at five", async ({ device }) => {
  const page = await openDemo(device)
  await block(page, "b_quote").locator(".pp-content").click()
  const add = page.getByRole("button", { name: "+ Version" })
  for (let i = 0; i < 4; i++) await add.click()
  await expect(block(page, "b_quote")).toHaveAttribute("data-count", "5")
  await add.click()
  await expect(page.locator(".sheet-root.is-open")).toContainText(/5/)
  await expect(block(page, "b_quote")).toHaveAttribute("data-count", "5")
})

test("Enter starts a fresh block with one version", async ({ device }) => {
  const page = await openDemo(device)
  const before = await page.locator(".pp-block").count()
  await block(page, "b_intro").locator(".pp-content").click()
  await page.keyboard.press("End")
  await page.keyboard.press("Enter")
  await page.keyboard.type("A new thought.")
  await expect(page.locator(".pp-block")).toHaveCount(before + 1)
  const fresh = page.locator(".pp-block", { hasText: "A new thought." })
  await expect(fresh).toHaveAttribute("data-count", "1")
})

/**
 * The preview frame is sandboxed with no scripts. Reading inside it, Playwright tries to run its
 * own helper there, and some Chromium builds log that being blocked as a console error. The page
 * itself has no scripts (packages/renderer tests check that).
 */
const sandboxNoise = /Blocked script execution in 'about:srcdoc'/

test("preview shows the chosen versions only", async ({ device, allowErrors }) => {
  allowErrors(sandboxNoise)
  const page = await openDemo(device)
  await page.getByRole("button", { name: "Preview" }).tap()
  const frame = page.frameLocator(".preview-frame")
  await expect(frame.locator("h1")).toHaveText("Welcome to PocketPress")
  await expect(frame.locator("article")).toContainText("I used to treat mornings as a race.")
  await expect(frame.locator("article")).not.toContainText("For years my mornings")
})

test("preview switches between themes", async ({ device, allowErrors }) => {
  allowErrors(sandboxNoise)
  const page = await openDemo(device)
  await page.getByRole("button", { name: "Preview" }).tap()
  const frame = page.frameLocator(".preview-frame")
  await expect(frame.locator("h1")).toHaveText("Welcome to PocketPress")
  await expect(page.getByRole("radio", { name: "Paper" })).toHaveAttribute("aria-checked", "true")
  const bg = () => frame.locator("body").evaluate((b) => getComputedStyle(b).backgroundColor)
  const paper = await bg()
  await page.getByRole("radio", { name: "Night" }).tap()
  await expect(page.getByRole("radio", { name: "Night" })).toHaveAttribute("aria-checked", "true")
  await expect.poll(bg).not.toBe(paper)
  // The preview runs no scripts and can't reach the app.
  await expect(page.locator(".preview-frame")).toHaveAttribute("sandbox", "")
})

test("the versions sheet updates as soon as a version is deleted", async ({ device }) => {
  const page = await openDemo(device)
  await block(page, "b_intro").locator(".pp-pager").tap()
  const sheet = page.locator(".sheet-root.is-open")
  const picks = sheet.locator(".variant-pick")
  const before = await picks.count()
  // Twice: after the first edit nothing else re-renders the screen (undo is already on), and
  // the check comes before the autosave would.
  await sheet.getByRole("button", { name: "Delete this version" }).first().tap()
  await expect(picks).toHaveCount(before - 1, { timeout: 300 })
  await sheet.getByRole("button", { name: "Delete this version" }).first().tap()
  await expect(picks).toHaveCount(before - 2, { timeout: 300 })
})

test("the alternatives sheet updates as soon as an option is removed", async ({ device }) => {
  const page = await openDemo(device)
  await block(page, "b_alt").locator(".pp-alt").first().tap()
  const sheet = page.locator(".sheet-root.is-open")
  await sheet.getByRole("button", { name: "Remove “on its own terms”" }).tap()
  await expect(sheet.locator(".chip-main")).toHaveText(["slowly", "unhurried"], { timeout: 300 })
  await sheet.getByRole("button", { name: "Remove “unhurried”" }).tap()
  await expect(sheet.locator(".chip-main")).toHaveText(["slowly"], { timeout: 300 })
})

test("an edit survives leaving with the browser's back, before the autosave pause", async ({ device }) => {
  const page = await openDemo(device)
  await typeAtEnd(page, "b_quote", " (kept)")
  await page.goBack()
  await page.locator(".posts-list").waitFor()
  await openPost(page, "Welcome to PocketPress")
  await expect(block(page, "b_quote")).toContainText("(kept)")
})

/** A fresh empty block after the intro, with the caret in it. */
const newBlock = async (page: import("@playwright/test").Page) => {
  await typeAtEnd(page, "b_intro", "")
  await page.keyboard.press("Enter")
}

test("markdown at the start of a line makes headings and quotes", async ({ device }) => {
  const page = await openDemo(device)
  await newBlock(page)
  await page.keyboard.type("## Coffee")
  await expect(page.locator('.pp-block[data-block-type="heading"]', { hasText: "Coffee" })).toHaveCount(1)
  await page.keyboard.press("Enter")
  await page.keyboard.type("> Slow down")
  await expect(page.locator('.pp-block[data-block-type="quote"]', { hasText: "Slow down" })).toHaveCount(1)
  await expect(page.locator(".pp-block", { hasText: "## " })).toHaveCount(0)
})

test("quotes, dashes and ellipses come out typographic", async ({ device }) => {
  const page = await openDemo(device)
  await newBlock(page)
  await page.keyboard.type(`She said "wait" -- it's late...`)
  await expect(page.locator(".pp-block", { hasText: "She said" }).locator(".pp-content")).toHaveText("She said “wait” — it’s late…")
})

test("a link can be added from the toolbar, changed and removed", async ({ device }) => {
  const page = await openDemo(device)
  await newBlock(page)
  await page.keyboard.type("read the docs")
  await page.keyboard.press("Shift+Home")
  await page.getByRole("button", { name: "Link" }).tap()
  const sheet = page.locator(".sheet-root.is-open")
  await sheet.getByLabel("Link address").fill("javascript:alert(1)")
  await sheet.getByRole("button", { name: "Add" }).tap()
  await expect(sheet.getByRole("alert")).toContainText("Only web and email")
  await sheet.getByLabel("Link address").fill("example.com/docs")
  await sheet.getByRole("button", { name: "Add" }).tap()
  const fresh = page.locator(".pp-block", { hasText: "read the docs" })
  await expect(fresh.locator("a")).toHaveAttribute("href", "https://example.com/docs")

  await fresh.locator("a").click()
  await page.getByRole("button", { name: "Link" }).tap()
  await page.locator(".sheet-root.is-open").getByRole("button", { name: "Remove link" }).tap()
  await expect(fresh.locator("a")).toHaveCount(0)
})

test("Redo brings back what Undo took away", async ({ device }) => {
  const page = await openDemo(device)
  await newBlock(page)
  await page.keyboard.type("temporary")
  const fresh = page.locator(".pp-block", { hasText: "temporary" })
  await page.getByRole("button", { name: "Undo" }).tap()
  await expect(page.locator(".pp-block", { hasText: "temporary" })).toHaveCount(0)
  await page.getByRole("button", { name: "Redo" }).tap()
  await expect(fresh).toHaveCount(1)
})

test("the word count follows the text", async ({ device }) => {
  const page = await openDemo(device)
  const count = page.locator(".word-count")
  const before = Number((await count.innerText()).split(" ")[0])
  await newBlock(page)
  await page.keyboard.type("three small words")
  await expect(count).toHaveText(`${before + 3} words`)
})

test("a sheet takes focus, keeps Tab inside, and gives focus back on Escape", async ({ device }) => {
  const page = await openDemo(device)
  await block(page, "b_alt").locator(".pp-alt").first().tap()
  const sheet = page.locator(".sheet-root.is-open .sheet")
  await expect(sheet).toBeFocused()
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press("Tab")
    expect(await sheet.evaluate((el) => el.contains(document.activeElement))).toBe(true)
  }
  await page.keyboard.press("Escape")
  await expect(page.locator(".sheet-root.is-open")).toHaveCount(0)
  expect(await page.evaluate(() => document.activeElement?.closest(".sheet") ?? null)).toBeNull()
})

test("typing - starts a list; Enter adds items; Enter on an empty item ends it", async ({ device }) => {
  const page = await openDemo(device)
  await newBlock(page)
  await page.keyboard.type("- milk")
  const list = page.locator('.pp-block[data-block-type="list"]')
  await expect(list).toHaveCount(1)
  await page.keyboard.press("Enter")
  await page.keyboard.type("eggs")
  await page.keyboard.press("Enter")
  await expect(list.locator(".pp-marker")).toHaveCount(3)
  await page.keyboard.press("Enter")
  await expect(list.locator(".pp-marker")).toHaveCount(2)
  await page.keyboard.type("Not a list item.")
  await expect(page.locator('.pp-block[data-block-type="paragraph"]', { hasText: "Not a list item." })).toHaveCount(1)
  await expect(list).toContainText("milk")
  await expect(list).toContainText("eggs")
})

test("the block-type button cycles through bullets and numbers", async ({ device }) => {
  const page = await openDemo(device)
  await newBlock(page)
  await page.keyboard.type("one")
  const kind = page.getByRole("button", { name: "Change block type" })
  // paragraph -> heading -> quote -> bullets -> numbers
  for (let i = 0; i < 3; i++) await kind.tap()
  const bullets = page.locator('.pp-block[data-block-type="list"][data-ordered="false"]')
  await expect(bullets).toHaveCount(1)
  await expect(bullets.locator(".pp-marker")).toHaveText(["•"])
  await kind.tap()
  await expect(page.locator('.pp-block[data-block-type="list"][data-ordered="true"] .pp-marker')).toHaveText(["1."])
})
