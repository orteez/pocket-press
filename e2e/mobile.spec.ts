import { expect, openList, openPost, test } from "./fixtures.ts"

test("the signed-in email is shown in full on a phone", async ({ device }) => {
  const email = "a.rather.long.address.for.testing@example-domain.com"
  const page = await device(email)
  await openList(page)
  const line = page.locator(".account-email")
  await expect(line).toHaveText(`Signed in as ${email}`)
  const clipped = await line.evaluate((el) => el.scrollWidth > el.clientWidth || el.getBoundingClientRect().right > window.innerWidth)
  expect(clipped).toBe(false)
  // The actions stay on screen and tappable beside nothing that's been squeezed.
  for (const name of ["Blog", "Assistants", "Sign out"]) await expect(page.getByRole("button", { name })).toBeInViewport()
})

test("the toolbar sits just above the keyboard, wherever the browser puts it", async ({ device }) => {
  const page = await device()
  await openList(page)
  await openPost(page, "Welcome")
  const toolbar = page.locator(".toolbar")
  const bottomOf = async () => (await toolbar.boundingBox())!.y + (await toolbar.boundingBox())!.height
  const innerHeight = await page.evaluate(() => window.innerHeight)
  expect(Math.abs((await bottomOf()) - innerHeight)).toBeLessThanOrEqual(2)

  // A keyboard 300px tall, as iOS reports it: the visual viewport shrinks, the layout doesn't.
  const keyboard = (height: number) =>
    page.evaluate((height) => {
      const vv = window.visualViewport!
      Object.defineProperty(vv, "height", { value: height, configurable: true })
      vv.dispatchEvent(new Event("resize"))
    }, height)
  await keyboard(innerHeight - 300)
  await expect.poll(bottomOf).toBeCloseTo(innerHeight - 300, -1)
  expect(Math.abs((await bottomOf()) - (innerHeight - 300))).toBeLessThanOrEqual(2)
  await expect(toolbar).toHaveClass(/is-docked/)

  await keyboard(innerHeight)
  await expect(toolbar).not.toHaveClass(/is-docked/)
  await expect.poll(async () => Math.abs((await bottomOf()) - innerHeight)).toBeLessThanOrEqual(2)
})

test("the toolbar keeps up with the keyboard-side viewport while scrolling, with no lag", async ({ device }) => {
  const page = await device()
  await openList(page)
  await openPost(page, "Welcome")
  const misses = await page.evaluate(async () => {
    const vv = window.visualViewport!
    const bar = document.querySelector(".toolbar")!
    const innerHeight = window.innerHeight
    Object.defineProperty(vv, "height", { value: innerHeight - 300, configurable: true })
    const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()))
    let misses = 0
    // The visual viewport pans up and down (as iOS does when scrolling with the keyboard open).
    for (let i = 0; i < 60; i++) {
      const top = Math.round(40 + 40 * Math.sin(i / 4))
      Object.defineProperty(vv, "offsetTop", { value: top, configurable: true })
      vv.dispatchEvent(new Event("scroll"))
      await frame()
      const r = bar.getBoundingClientRect()
      if (Math.abs(r.bottom - (top + innerHeight - 300)) > 1) misses++
    }
    return misses
  })
  expect(misses).toBe(0)
})

test("with the keyboard up, only the text scrolls: the page and the toolbar stay put", async ({ device }) => {
  const page = await device()
  await openList(page)
  await openPost(page, "Welcome")
  const innerHeight = await page.evaluate(() => window.innerHeight)
  // A 300px keyboard, as iOS reports it.
  await page.evaluate((height) => {
    const vv = window.visualViewport!
    Object.defineProperty(vv, "height", { value: height, configurable: true })
    vv.dispatchEvent(new Event("resize"))
  }, innerHeight - 300)
  const toolbar = page.locator(".toolbar")
  await expect.poll(async () => (await toolbar.boundingBox())!.y + (await toolbar.boundingBox())!.height).toBeCloseTo(innerHeight - 300, -1)

  // Enough text to scroll, typed at the end the way a writer would.
  await page.locator(".pp-editor .ProseMirror").tap()
  await page.keyboard.press("ControlOrMeta+End")
  for (let i = 0; i < 30; i++) await page.keyboard.type(`\nLine ${i}`)

  // The caret followed the typing inside the frame and sits above the toolbar.
  const caretOk = await page.evaluate(() => {
    const range = getSelection()!.getRangeAt(0).cloneRange()
    const r = range.getClientRects()[0] ?? (range.startContainer as Element).getBoundingClientRect?.() ?? range.getBoundingClientRect()
    const bar = document.querySelector(".toolbar")!.getBoundingClientRect()
    return r.bottom <= bar.top + 1 && r.top >= 0
  })
  expect(caretOk).toBe(true)

  const before = await toolbar.boundingBox()
  const state = await page.evaluate(async () => {
    const scroller = document.querySelector(".editor-scroll")!
    const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()))
    scroller.scrollTop = 0
    await frame()
    const tops: number[] = []
    for (let i = 0; i < 20; i++) {
      scroller.scrollTop = i * 40
      await frame()
      tops.push(document.querySelector(".toolbar")!.getBoundingClientRect().top)
    }
    return {
      scrolled: scroller.scrollTop > 0,
      windowScroll: window.scrollY,
      pageScrollable: document.scrollingElement!.scrollHeight - window.innerHeight,
      toolbarMoved: Math.max(...tops) - Math.min(...tops)
    }
  })
  expect(state.scrolled).toBe(true)
  expect(state.windowScroll).toBe(0)
  expect(state.pageScrollable).toBeLessThanOrEqual(1)
  expect(state.toolbarMoved).toBe(0)
  expect((await toolbar.boundingBox())!.y).toBeCloseTo(before!.y, 0)
})

test("the blog address suggested from an email is never a reserved word, and says so if you type one", async ({ device }) => {
  const page = await device("test@demo.com")
  await page.goto("/?view=blog")
  const address = page.getByLabel("Address")
  await expect(address).toHaveValue("test-blog")
  await expect(page.getByRole("alert")).toHaveCount(0)
  await address.fill("writer")
  await expect(page.getByRole("alert")).toContainText("kept for the service")
  await address.fill("ab")
  await expect(page.getByRole("alert")).toContainText("3 to 30")
  await address.fill("slow-notes")
  await expect(page.getByRole("alert")).toHaveCount(0)
})

test("theme previews show each theme's own look and picking one selects it", async ({ device }) => {
  const page = await device()
  await page.goto("/?view=blog")
  await page.getByLabel("Blog name").fill("Slow Notes")
  await expect(page.locator(".theme-card iframe")).toHaveCount(3)
  const looks = await page.locator(".theme-card iframe").evaluateAll((frames) => frames.map((f) => (f as HTMLIFrameElement).srcdoc))
  expect(new Set(looks).size).toBe(3) // three different pages, not one
  for (const html of looks) expect(html).toContain("Slow Notes")
  await page.getByRole("radio", { name: "Night" }).tap()
  await expect(page.getByRole("radio", { name: "Night" })).toHaveAttribute("aria-checked", "true")
  await expect(page.getByRole("radio", { name: "Paper" })).toHaveAttribute("aria-checked", "false")
})

test("tapping a button doesn't flash a square highlight over it", async ({ device }) => {
  const page = await device()
  await openList(page)
  const bad = await page.evaluate(() =>
    [...document.querySelectorAll("button, a")].filter((el) => {
      const s = getComputedStyle(el) as CSSStyleDeclaration & { webkitTapHighlightColor: string }
      return s.webkitTapHighlightColor !== "rgba(0, 0, 0, 0)"
    }).map((el) => el.className || el.textContent)
  )
  expect(bad).toEqual([])
})

test("with the keyboard up, every slash command can still be reached", async ({ device }) => {
  const page = await device()
  await openList(page)
  await openPost(page, "Welcome")
  const innerHeight = await page.evaluate(() => window.innerHeight)
  const keyboard = async (visible: number) => {
    await page.evaluate((height) => {
      const vv = window.visualViewport!
      Object.defineProperty(vv, "height", { value: height, configurable: true })
      vv.dispatchEvent(new Event("resize"))
    }, visible)
    await expect.poll(async () => (await page.locator(".editor-frame").boundingBox())!.height).toBe(visible)
  }
  // About the room an iPhone leaves around the caret with its keyboard up: enough for two columns.
  await keyboard(innerHeight - 260)
  await page.locator(".pp-editor .ProseMirror").tap()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.press("Enter")
  await page.keyboard.type("/")

  const menu = page.locator(".slash-menu")
  const options = menu.getByRole("option")
  await expect(options).toHaveCount(8)
  /** How many options are fully inside the menu, with the menu itself on screen above the toolbar. */
  const reachable = () =>
    menu.evaluate((el) => {
      const m = el.getBoundingClientRect()
      const bar = document.querySelector(".toolbar")!.getBoundingClientRect()
      if (m.top < 0 || m.bottom > bar.top) return -1
      return [...el.children].filter((c) => {
        const r = c.getBoundingClientRect()
        return r.top >= m.top && r.bottom <= m.bottom
      }).length
    })
  await expect.poll(reachable).toBe(8)
  await expect(menu).toHaveAttribute("data-columns", "2")

  // Almost no room at all: the menu scrolls, and the arrows keep the choice in view.
  await keyboard(220)
  await expect.poll(() => menu.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
  await expect.poll(() => menu.evaluate((el) => el.getBoundingClientRect().top >= 0)).toBe(true)
  const selectedInView = () =>
    menu.evaluate((el) => {
      const m = el.getBoundingClientRect()
      const r = el.querySelector(".is-selected")!.getBoundingClientRect()
      return r.top >= m.top && r.bottom <= m.bottom
    })
  for (let i = 0; i < 7; i++) {
    await page.keyboard.press("ArrowDown")
    await expect.poll(selectedInView).toBe(true)
  }
  await expect(menu.locator(".is-selected")).toContainText("New version")
})

test("on a small phone with the keyboard up, every block type in the picker can still be reached", async ({ device }) => {
  const page = await device()
  await page.setViewportSize({ width: 320, height: 568 })
  await openList(page)
  await openPost(page, "Welcome")
  const keyboard = async (visible: number) => {
    await page.evaluate((height) => {
      const vv = window.visualViewport!
      Object.defineProperty(vv, "height", { value: height, configurable: true })
      vv.dispatchEvent(new Event("resize"))
    }, visible)
    await expect.poll(async () => (await page.locator(".editor-frame").boundingBox())!.height).toBe(visible)
  }
  await keyboard(568 - 260)
  await page.locator(".pp-editor .ProseMirror").tap()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.press("Enter")
  await page.keyboard.type("Small screen")

  /** Where the writer is typing: it must not move, and the editor must keep the keyboard. */
  const caret = () =>
    page.evaluate(() => {
      const s = getSelection()!
      return { typing: document.activeElement?.classList.contains("ProseMirror"), text: s.anchorNode?.textContent, at: s.anchorOffset }
    })
  const before = { typing: true, text: "Small screen", at: 12 }
  await expect.poll(caret).toEqual(before)

  const button = page.getByRole("button", { name: "Change block type" })
  await button.tap()
  const menu = page.getByRole("menu", { name: "Block type" })
  const items = menu.locator("button")
  await expect(items).toHaveCount(8)
  /** How many items are fully inside the picker, with the picker itself on screen above the toolbar. */
  const reachable = () =>
    menu.evaluate((el) => {
      const m = el.getBoundingClientRect()
      const bar = document.querySelector(".toolbar")!.getBoundingClientRect()
      if (m.top < 0 || m.bottom > bar.top || m.left < 0 || m.right > window.innerWidth) return -1
      return [...el.children].filter((c) => {
        const r = c.getBoundingClientRect()
        return r.top >= m.top && r.bottom <= m.bottom && c.scrollWidth <= c.clientWidth
      }).length
    })
  await expect.poll(reachable).toBe(8)
  await expect(menu).toHaveAttribute("data-columns", "2")
  expect(await caret()).toEqual(before)

  // Almost no room at all, with the picker already open: it scrolls, down to the last item.
  await keyboard(200)
  await expect.poll(() => menu.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
  await expect.poll(() => menu.evaluate((el) => el.getBoundingClientRect().top >= 0)).toBe(true)
  await expect(menu.getByRole("menuitemradio", { name: "Paragraph" })).toBeInViewport({ ratio: 1 })
  await menu.evaluate((el) => (el.scrollTop = el.scrollHeight))
  await expect(menu.getByRole("menuitem", { name: "Picture" })).toBeInViewport({ ratio: 1 })

  // With the keyboard away there is room for one column again.
  await keyboard(568)
  await expect(menu).not.toHaveAttribute("data-columns")
  await expect.poll(reachable).toBe(8)

  await keyboard(568 - 260)
  await expect.poll(reachable).toBe(8)
  await menu.getByRole("menuitemradio", { name: "Heading", exact: true }).tap()
  await expect(menu).toBeHidden()
  await expect(page.locator('.pp-block[data-block-type="heading"]', { hasText: "Small screen" })).toHaveCount(1)
  await expect.poll(caret).toEqual(before)
})
