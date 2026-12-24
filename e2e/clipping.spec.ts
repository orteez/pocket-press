import { apiAs, expect, openList, openPost, test, type Device } from "./fixtures.ts"

/**
 * Walks the app's screens at phone widths and reports text that is cut off or pushed past the
 * screen edge. Things that scroll on purpose (the toolbar, tag filter, theme cards) are fine as
 * long as their *content* isn't what's being squeezed; line-clamped excerpts are fine too.
 */
const audit = (page: Device) =>
  page.evaluate(() => {
    const out: Array<string> = []
    const W = window.innerWidth
    const name = (el: Element) => {
      const t = (el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 40)
      return `${el.tagName.toLowerCase()}${el.className && typeof el.className === "string" ? "." + el.className.split(" ")[0] : ""} “${t}”`
    }
    if (document.documentElement.scrollWidth > W + 1) out.push(`page scrolls sideways (${document.documentElement.scrollWidth} > ${W})`)
    const scrollers = (el: Element) => {
      for (let p = el.parentElement; p; p = p.parentElement) {
        const o = getComputedStyle(p).overflowX
        if (o === "auto" || o === "scroll") return true
      }
      return false
    }
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect()
      const s = getComputedStyle(el)
      return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none" && s.opacity !== "0"
    }
    for (const el of document.querySelectorAll("body *")) {
      if (!visible(el) || el.classList.contains("post-archive") /* hidden on touch on purpose: the swipe is the way */ || el.closest("iframe, svg, .theme-card-page, .sheet:not(.is-open)")) continue
      if (el.closest(".sheet-root:not(.is-open)")) continue
      const s = getComputedStyle(el)
      const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && (n.textContent ?? "").trim() !== "")
      const r = el.getBoundingClientRect()
      if (hasText && !scrollers(el) && (r.right > W + 1 || r.left < -1)) out.push(`off screen: ${name(el)} [${Math.round(r.left)}..${Math.round(r.right)}]`)
      if (s.textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth + 1) out.push(`ellipsis cuts: ${name(el)}`)
      const clips = s.overflowX === "hidden" || s.overflowX === "clip" || s.overflowY === "hidden"
      const clamped = s.webkitLineClamp !== "none" && s.webkitLineClamp !== ""
      if (hasText && clips && !clamped && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)) out.push(`overflow hidden cuts: ${name(el)} (${el.scrollWidth}x${el.scrollHeight} in ${el.clientWidth}x${el.clientHeight})`)
      // Buttons whose label doesn't fit on one line of its own box.
      if (el instanceof HTMLButtonElement && !el.classList.contains("pp-pager") && el.scrollWidth > el.clientWidth + 1 && !scrollers(el)) out.push(`button label cut: ${name(el)}`)
    }
    // Fingers need room: buttons smaller than 36px either way are hard to hit.
    for (const el of document.querySelectorAll("button, a[role=button], summary")) {
      if (!visible(el) || el.classList.contains("post-archive") || el.closest("iframe, .theme-card-page")) continue
      const r = el.getBoundingClientRect()
      const inBar = el.closest(".toolbar") !== null // nine buttons share the full width, edge to edge
      const pager = el.classList.contains("pp-pager") // its hit area is padded past the dots
      if (!pager && (r.height < 34 || (!inBar && r.width < 34)) && !el.closest("p, li.series-item")) out.push(`small tap target (${Math.round(r.width)}x${Math.round(r.height)}): ${name(el)}`)
    }
    // Horizontal scrollers whose last item is hidden with nothing hinting there's more.
    for (const el of document.querySelectorAll(".toolbar")) {
      if (visible(el) && el.scrollWidth > el.clientWidth + 1) out.push(`scrolls sideways (content cut at the edge): ${name(el)} (${el.scrollWidth} > ${el.clientWidth})`)
    }
    return out
  })

const widths = [320, 390]
const found: Array<string> = []
const check = async (page: Device, screen: string) => {
  for (const width of widths) {
    await page.setViewportSize({ width, height: 700 })
    await page.waitForTimeout(150)
    for (const f of await audit(page)) found.push(`${screen} @${width}: ${f}`)
  }
}

test("no text is cut off or pushed off screen", async ({ device, server }) => {
  const page = await device("a.rather.long.address.for.testing@example-domain.com")
  await openList(page)
  await check(page, "posts list")

  // A post with a long title and tags, so the list and editor have something to squeeze.
  await openPost(page, "Welcome")
  await page.locator(".title-input").fill("A very long title for a post that will certainly need more than one line on a phone")
  await check(page, "editor")
  await page.getByRole("button", { name: "Versions" }).click({ force: true }).catch(() => {})
  await page.waitForTimeout(400)
  await check(page, "versions sheet")
  await page.keyboard.press("Escape")
  await page.getByRole("button", { name: "‹ Posts" }).click()
  await page.locator(".posts-list").waitFor()
  await check(page, "posts list with a long title")

  // Publish: create the blog from the sheet, publish, then look at the sheet again.
  await page.locator(".post-open").first().click()
  await page.locator(".pp-block").first().waitFor()
  await page.locator(".topbar").getByRole("button", { name: "Publish" }).click()
  await page.getByRole("dialog", { name: "Publish" }).getByLabel("Blog name").fill("A blog with a rather long name indeed")
  await check(page, "publish: set up blog")
  await page.getByRole("button", { name: "Create blog" }).click()
  await page.getByRole("dialog", { name: "Publish" }).getByRole("button", { name: /^Options/ }).click()
  await page.getByRole("dialog", { name: "Publish" }).getByLabel("New series title").fill("A series with a long title for checking wrapping")
  await page.getByRole("button", { name: "Add", exact: true }).click()
  await page.waitForTimeout(300)
  await check(page, "publish: ready")
  await page.getByRole("dialog", { name: "Publish" }).getByRole("button", { name: /^Options/ }).click()
  await check(page, "publish: options folded")
  await page.getByRole("dialog", { name: "Publish" }).locator(".primary-btn").click()
  await page.waitForTimeout(500)
  await check(page, "publish: published")
  await page.keyboard.press("Escape")

  for (const [view, label] of [["blog", "blog screen"], ["account", "account"], ["settings", "settings"], ["invites", "invites"], ["assistants", "assistants"], ["inbox", "inbox"], ["capture", "capture"]] as const) {
    await page.goto(`/?view=${view}`)
    await page.waitForTimeout(500)
    await check(page, label)
  }

  // Assistants with a token just made (long secret) and the inbox with a long fragment.
  await page.goto("/?view=assistants")
  const name = page.getByLabel(/name/i).first()
  if (await name.count()) {
    await name.fill("My assistant on a rather long named device")
    await page.getByRole("button", { name: /create|add|new/i }).first().click().catch(() => {})
    await page.waitForTimeout(500)
    await check(page, "assistants with token")
  }
  const api = apiAs(server, page)
  void api
  await page.goto("/?view=capture")
  await page.locator("textarea").fill("A fragment with a Supercalifragilisticexpialidocious-looking-unbroken-word-that-is-very-long and then more text after it.")
  await page.waitForTimeout(600)
  await page.getByRole("button", { name: "Done" }).click()
  await page.waitForTimeout(500)
  await check(page, "inbox with a long fragment")

  // Signed out.
  const out = await device(null)
  await out.goto("/")
  await check(out, "sign in")
  await out.goto("/?signin_error=unverified_email")
  await out.waitForTimeout(300)
  await check(out, "sign in with a notice")

  expect(found, `clipped text:\n${found.join("\n")}`).toEqual([])
})
