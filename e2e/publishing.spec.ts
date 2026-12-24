import { readableAccent } from "../packages/renderer/src/themes.ts"
import { apiAs, backToList, block, expect, openList, openPost, test, typeAtEnd, type Device } from "./fixtures.ts"

const publishButton = (page: Device) => page.locator(".topbar").getByRole("button", { name: "Publish" })
const sheet = (page: Device) => page.getByRole("dialog", { name: "Publish" })
/** The folded row that holds a post's theme and series. */
const options = (page: Device) => sheet(page).getByRole("button", { name: /^Options/ })

/** Open the demo post's publish sheet and create a blog from it. */
const publishDemo = async (page: Device) => {
  await openList(page)
  await openPost(page, "Welcome")
  await publishButton(page).tap()
  await sheet(page).getByLabel("Blog name").fill("Slow Notes")
  await sheet(page).getByLabel("Address").fill("amy")
  await sheet(page).getByRole("button", { name: "Create blog" }).tap()
  await sheet(page).getByRole("button", { name: "Publish", exact: true }).tap()
  await expect(sheet(page).locator(".publish-status")).toContainText("It's live on Slow Notes")
}

test("publishing puts the chosen versions on the blog", async ({ device, server }) => {
  const a = await device()
  await publishDemo(a)
  await expect(sheet(a).locator(".publish-link")).toHaveText(/\/@amy\/welcome-to-pocketpress ↗$/)
  await expect(sheet(a).getByRole("button", { name: /^(Share|Copy link)$/ })).toBeEnabled()
  await expect(sheet(a).getByRole("button", { name: "Up to date" })).toHaveCount(0)

  // Anyone can read it, signed in or not.
  const reader = await device(null)
  const res = await reader.goto(`${server.url}/@amy/welcome-to-pocketpress`)
  expect(res!.status()).toBe(200)
  expect(res!.headers()["content-security-policy"]).toContain("default-src 'none'")
  await expect(reader.locator("h1")).toHaveText("Welcome to PocketPress")
  await expect(reader.locator("article")).toContainText("I used to treat mornings as a race.")
  await expect(reader.locator("article")).not.toContainText("For years my mornings")
  await expect(reader.locator("article")).not.toContainText("Mornings used to be a race I never chose to run.")

  await reader.goto(`${server.url}/@amy`)
  await expect(reader.locator(".site-title")).toHaveText("Slow Notes")
  await expect(reader.locator(".post-link")).toHaveText(["Welcome to PocketPress"])
  const feed = await reader.request.get(`${server.url}/@amy/feed.xml`)
  expect(await feed.text()).toContain("<title>Welcome to PocketPress</title>")
})

test("edits stay private until they're published", async ({ device, server }) => {
  const a = await device()
  await publishDemo(a)
  await sheet(a).getByRole("button", { name: /^(Share|Copy link)$/ }).waitFor()
  await a.keyboard.press("Escape")
  await typeAtEnd(a, "b_help", " A late addition.")

  const reader = await device(null)
  await reader.goto(`${server.url}/@amy/welcome-to-pocketpress`)
  await expect(reader.locator("article")).not.toContainText("A late addition.")

  await publishButton(a).tap()
  await expect(sheet(a).locator(".publish-status")).toContainText("changes readers don't see yet")
  await sheet(a).getByRole("button", { name: "Publish changes" }).tap()
  await expect(sheet(a).locator(".publish-status")).toContainText("Your changes are live")
  await reader.reload()
  await expect(reader.locator("article")).toContainText("A late addition.")
})

test("unpublishing takes the post down", async ({ device, server }) => {
  const a = await device()
  await publishDemo(a)
  await sheet(a).getByRole("button", { name: "Unpublish" }).tap()
  await expect(sheet(a).locator(".publish-status")).toContainText("Not published")
  const res = await (await device(null)).goto(`${server.url}/@amy/welcome-to-pocketpress`)
  expect(res!.status()).toBe(404)
})

test("undoing a take-down republishes at the same address", async ({ device, server }) => {
  const a = await device()
  await publishDemo(a)
  await sheet(a).getByRole("button", { name: "Unpublish" }).tap()
  await expect(a.locator(".undo-bar")).toContainText("Taken off your blog")
  await a.locator(".undo-bar button").tap()
  // Back as it was, without celebrating a second time.
  await expect(sheet(a).locator(".publish-status")).toContainText("Readers see the latest version", { timeout: 10_000 })
  const res = await (await device(null)).goto(`${server.url}/@amy/welcome-to-pocketpress`)
  expect(res!.status()).toBe(200)
})

test("the list marks published posts", async ({ device }) => {
  const a = await device()
  await publishDemo(a)
  await a.keyboard.press("Escape")
  await backToList(a)
  await expect(a.locator("li", { hasText: "Welcome to PocketPress" }).locator(".post-badge")).toHaveText("Published")
})

test("publishing waits for a connection", async ({ device }) => {
  const a = await device()
  await openList(a)
  await openPost(a, "Welcome")
  await a.route("**/api/**", (r) => r.abort())
  await publishButton(a).tap()
  await expect(sheet(a)).toContainText("You're offline")
  await a.unroute("**/api/**")
  await sheet(a).getByRole("button", { name: "Try again" }).tap()
  await expect(sheet(a).getByLabel("Blog name")).toBeVisible()
})

test("the blog screen sets the name, address and theme", async ({ device, server }) => {
  const a = await device()
  const api = apiAs(server, a)
  await openList(a)
  await a.getByRole("button", { name: "Blog" }).tap()
  await a.getByLabel("Blog name").fill("Night Notes")
  await a.getByLabel("Address").fill("night-owl")
  await a.getByLabel("About (optional)").fill("Written after dark")
  await a.getByRole("radio", { name: "Night" }).tap()
  await a.getByRole("button", { name: "Create blog" }).tap()
  await expect(a.getByRole("status")).toHaveText("Saved.")
  await expect(a.locator(".info-url").first()).toHaveText(/\/@night-owl$/)
  expect((await api("/blog")).body).toMatchObject({ handle: "night-owl", title: "Night Notes", themeId: "night" })

  // A reserved address is refused before it's sent.
  await a.getByLabel("Address").fill("www")
  await a.getByRole("button", { name: "Save" }).tap()
  await expect(a.locator(".form-error")).toContainText("reserved")
})

test("an accent colour shows in the preview and on the blog, shaded where it can't be read", async ({ device, server }) => {
  const a = await device()
  await publishDemo(a)
  await a.keyboard.press("Escape")
  await backToList(a)
  await a.getByRole("button", { name: "Blog" }).tap()
  await a.getByRole("radio", { name: "Blue" }).tap()
  await expect(a.locator(".accent-sample u")).toHaveCSS("color", "rgb(29, 78, 216)")
  await expect(a.getByRole("status")).toHaveText("Too faint to read on Night, so that theme uses another shade of it.")
  await a.getByRole("button", { name: "Save" }).tap()
  await expect(a.getByRole("status").filter({ hasText: "Saved." })).toBeVisible()

  const reader = await device(null)
  await reader.goto(`${server.url}/@amy/welcome-to-pocketpress`)
  // The page's own policy lets the new stylesheet through: the colour really applies.
  await expect(reader.locator(".site-feed")).toHaveCSS("font-size", "13.6px")
  expect(await reader.locator("a.site-title").evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--c-accent"))).toBe("#1d4ed8")

  await a.getByRole("button", { name: "‹ Posts" }).tap()
  await openPost(a, "Welcome")
  await a.getByRole("button", { name: "Preview" }).tap()
  const shown = () => a.frameLocator(".preview-frame").locator("body").evaluate((el) => getComputedStyle(el).getPropertyValue("--c-accent"))
  await expect.poll(shown).toBe("#1d4ed8")
  await a.getByRole("radio", { name: "Night" }).tap()
  await expect.poll(shown).toBe(readableAccent("night", "#1d4ed8"))
})

test("tags sync between phones and filter the list", async ({ device, server }) => {
  const a = await device()
  const api = apiAs(server, a)
  await openList(a)
  await openPost(a, "Welcome")
  const input = a.getByLabel("Add a tag")
  await input.fill("Slow mornings")
  await input.press("Enter")
  await input.fill("#tea, coffee")
  await expect(a.locator(".tag-chip")).toHaveText(["#slow mornings×", "#tea×", "#coffee×"])
  await a.getByRole("button", { name: "Remove tag coffee" }).tap()
  await expect.poll(async () => (await api<Array<{ tags: Array<string> }>>("/posts")).body[0]?.tags).toEqual(["slow mornings", "tea"])

  await backToList(a)
  await a.getByRole("button", { name: "+ New post" }).click()
  await a.locator(".title-input").fill("Untagged")
  await a.locator(".title-input").press("Enter")
  await a.keyboard.type("No tags here.")
  await backToList(a)
  await expect(a.locator(".post-title")).toHaveText(["Untagged", "Welcome to PocketPress"])
  const filter = a.getByRole("toolbar", { name: "Filter by tag" })
  await filter.getByRole("button", { name: "#tea" }).tap()
  await expect(a.locator(".post-title")).toHaveText(["Welcome to PocketPress"])
  await filter.getByRole("button", { name: "All" }).tap()
  await expect(a.locator(".post-title")).toHaveCount(2)

  const b = await device()
  await openList(b)
  await expect(b.locator("li", { hasText: "Welcome to PocketPress" }).locator(".post-tags")).toHaveText("#slow mornings #tea")
})

test("tags go out with the post and get their own pages", async ({ device, server }) => {
  const a = await device()
  await openList(a)
  await openPost(a, "Welcome")
  await a.getByLabel("Add a tag").fill("tea")
  await a.getByLabel("Add a tag").press("Enter")
  await expect(block(a, "b_help")).toBeVisible()
  await publishButton(a).tap()
  await sheet(a).getByLabel("Blog name").fill("Slow Notes")
  await sheet(a).getByLabel("Address").fill("amy")
  await sheet(a).getByRole("button", { name: "Create blog" }).tap()
  await sheet(a).getByRole("button", { name: "Publish", exact: true }).tap()
  await expect(sheet(a).locator(".publish-status")).toContainText("It's live on Slow Notes")

  const reader = await device(null)
  await reader.goto(`${server.url}/@amy/welcome-to-pocketpress`)
  await reader.getByRole("link", { name: "#tea" }).click()
  await expect(reader).toHaveURL(`${server.url}/@amy/tags/tea`)
  await expect(reader.locator("h1")).toHaveText("#tea")
  await expect(reader.locator(".post-link")).toHaveText(["Welcome to PocketPress"])
})

test("a list publishes as a list", async ({ device, server }) => {
  const a = await device()
  await openList(a)
  await openPost(a, "Welcome")
  await typeAtEnd(a, "b_intro", "")
  await a.keyboard.press("Enter")
  await a.keyboard.type("1. first")
  await a.keyboard.press("Enter")
  await a.keyboard.type("second")
  await publishButton(a).tap()
  await sheet(a).getByLabel("Blog name").fill("Slow Notes")
  await sheet(a).getByLabel("Address").fill("amy")
  await sheet(a).getByRole("button", { name: "Create blog" }).tap()
  await sheet(a).getByRole("button", { name: "Publish", exact: true }).tap()
  await expect(sheet(a).locator(".publish-status")).toContainText("It's live on Slow Notes")
  const reader = await device(null)
  await reader.goto(`${server.url}/@amy/welcome-to-pocketpress`)
  await expect(reader.locator("article ol li")).toHaveText(["first", "second"])
})

test("posts publish into a series that readers can follow", async ({ device, server }) => {
  const a = await device()
  await publishDemo(a)
  await options(a).tap()
  await sheet(a).getByLabel("New series title").fill("Slow mornings")
  await sheet(a).getByRole("button", { name: "Add", exact: true }).tap()
  await expect(sheet(a).getByRole("radio", { name: "Slow mornings" })).toHaveAttribute("aria-checked", "true")
  await sheet(a).getByRole("button", { name: "Publish changes" }).tap()
  await expect(sheet(a).locator(".publish-status")).toContainText("Your changes are live")

  const reader = await device(null)
  await reader.goto(`${server.url}/@amy/welcome-to-pocketpress`)
  await expect(reader.locator(".series-note")).toContainText("Part 1 of 1 in Slow mornings")
  await reader.goto(`${server.url}/@amy/series/slow-mornings`)
  await expect(reader.locator("h1")).toHaveText("Slow mornings")
  await expect(reader.locator(".post-link")).toHaveText(["Welcome to PocketPress"])
  await reader.goto(`${server.url}/@amy`)
  await expect(reader.locator(".series-list")).toContainText("Slow mornings")
})

test("on a small phone the publish options stay folded, say what's chosen, and never sit under Publish", async ({ device }) => {
  const a = await device()
  await a.setViewportSize({ width: 320, height: 568 })
  await publishDemo(a)
  const publish = sheet(a).getByRole("button", { name: /^(Publish|Publish changes|Share|Copy link)$/ })
  /** Nothing that scrolls reaches down behind the button. */
  const clearOfButton = async () => {
    const body = (await sheet(a).locator(".publish-body").boundingBox())!
    const button = (await publish.boundingBox())!
    expect(body.y + body.height).toBeLessThanOrEqual(button.y)
    await expect(publish).toBeInViewport({ ratio: 1 })
  }

  await expect(options(a)).toHaveAttribute("aria-expanded", "false")
  await expect(options(a)).toContainText("Paper theme (blog's) · No series")
  await expect(options(a)).toBeInViewport({ ratio: 1 })
  await expect(sheet(a).getByRole("radio")).toHaveCount(0)
  await clearOfButton()

  // A keyboard opens it: it is a real button.
  await options(a).focus()
  await a.keyboard.press("Enter")
  await expect(options(a)).toHaveAttribute("aria-expanded", "true")
  await clearOfButton()
  // The chosen card lines up with the sheet's margin, its border and ring whole.
  const card = (await sheet(a).locator(".theme-card.is-active").boundingBox())!
  expect(Math.round(card.x)).toBe(16)

  await sheet(a).getByRole("radio", { name: "Night" }).tap()
  await sheet(a).getByLabel("New series title").fill("Slow mornings")
  await options(a).tap()
  await expect(options(a)).toContainText("Night theme · No series · “Slow mornings” not added yet")
  await options(a).tap()
  await sheet(a).getByRole("button", { name: "Add", exact: true }).tap()
  await expect(sheet(a).getByRole("radio", { name: "Slow mornings" })).toHaveAttribute("aria-checked", "true")
  await clearOfButton()
  await options(a).tap()
  await expect(options(a)).toContainText("Night theme · Series: Slow mornings")
  await clearOfButton()
})

test("reopening the publish sheet shows the post's theme, folded and then scrolled to its card", async ({ device }) => {
  const a = await device()
  await a.setViewportSize({ width: 320, height: 568 })
  await publishDemo(a)
  await options(a).tap()
  await sheet(a).getByRole("radio", { name: "Night" }).tap()
  await sheet(a).getByRole("button", { name: "Publish changes" }).tap()
  await expect(sheet(a).getByRole("button", { name: /^(Share|Copy link)$/ })).toBeEnabled()
  await expect(sheet(a).getByRole("button", { name: "Up to date" })).toHaveCount(0)
  await a.keyboard.press("Escape")

  await publishButton(a).tap()
  await expect(options(a)).toHaveAttribute("aria-expanded", "false")
  await expect(options(a)).toContainText("Night theme")
  await options(a).tap()
  // The last card of the row, which starts far past the right edge.
  const card = (await sheet(a).locator(".theme-card.is-active").boundingBox())!
  expect(card.x).toBeGreaterThanOrEqual(0)
  expect(Math.round(card.x + card.width)).toBe(320 - 16)
})

test("a failed publish says so with the options folded", async ({ device }) => {
  const a = await device()
  await publishDemo(a)
  await options(a).tap()
  await sheet(a).getByRole("radio", { name: "Night" }).tap()
  await options(a).tap()
  await a.context().setOffline(true)
  await sheet(a).getByRole("button", { name: "Publish changes" }).tap()
  await expect(sheet(a).getByRole("alert")).toHaveText("Couldn't reach the server. Try again.")
  await expect(sheet(a).getByRole("alert")).toBeInViewport({ ratio: 1 })
  await expect(options(a)).toHaveAttribute("aria-expanded", "false")
})

/**
 * Stand in for the phone's share sheet and clipboard, recording what they're handed.
 * `share: "none"` is a browser without sharing; anything else is the error it rejects with, or "ok".
 * It lasts through page loads, and applies to the page as it is now.
 */
const stubSharing = async (page: Device, { share = "ok", clipboard = true }: { share?: string; clipboard?: boolean } = {}) => {
  const stub = ([share, clipboard]: readonly [string, boolean]) => {
    const w = window as unknown as { shared: Array<ShareData>; copied: Array<string> }
    w.shared = []
    w.copied = []
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: share === "none" ? undefined : async (data: ShareData) => {
        w.shared.push(data)
        if (share !== "ok") throw new DOMException("stubbed", share as string)
      }
    })
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          if (!clipboard) throw new DOMException("stubbed", "NotAllowedError")
          w.copied.push(text)
        }
      }
    })
  }
  await page.addInitScript(stub, [share, clipboard] as const)
  await page.evaluate(stub, [share, clipboard] as const)
}
const shared = (page: Device) => page.evaluate(() => (window as unknown as { shared: Array<ShareData> }).shared)
const copied = (page: Device) => page.evaluate(() => (window as unknown as { copied: Array<string> }).copied)

/** Close the publish sheet and open it again. */
const reopen = async (page: Device) => {
  await page.keyboard.press("Escape")
  await expect(sheet(page)).toBeHidden()
  await publishButton(page).tap()
  await expect(sheet(page).locator(".publish-status")).toContainText("Readers see the latest version")
}

test("sharing hands the phone the published title and address, and cancelling is not an error", async ({ device }) => {
  const a = await device()
  await stubSharing(a, { share: "AbortError" })
  await publishDemo(a)
  const url = (await sheet(a).locator(".publish-link").getAttribute("href"))!
  await reopen(a)
  await sheet(a).getByRole("button", { name: "Share", exact: true }).tap()
  expect(await shared(a)).toEqual([{ title: "Welcome to PocketPress", url }])
  await expect(sheet(a).getByRole("button", { name: "Share", exact: true })).toBeVisible()
  await expect(sheet(a).getByRole("alert")).toHaveCount(0)

  // Any other failure says what to do instead.
  await stubSharing(a, { share: "NotAllowedError" })
  await sheet(a).getByRole("button", { name: "Share", exact: true }).tap()
  await expect(sheet(a).getByRole("alert")).toHaveText("Couldn't copy the link. Press and hold the address above to copy it.")
})

test("without a share sheet the button copies the link and says so", async ({ device }) => {
  const a = await device()
  await stubSharing(a, { share: "none" })
  await publishDemo(a)
  const url = (await sheet(a).locator(".publish-link").getAttribute("href"))!
  await reopen(a)
  await sheet(a).getByRole("button", { name: "Copy link" }).tap()
  await expect(sheet(a).getByRole("button", { name: "Copied" })).toBeVisible()
  await expect(sheet(a).getByRole("status").filter({ hasText: "Link copied" })).toHaveCount(1)
  expect(await copied(a)).toEqual([url])
  await expect(sheet(a).getByRole("button", { name: "Copy link" })).toBeVisible()

  await stubSharing(a, { share: "none", clipboard: false })
  await sheet(a).getByRole("button", { name: "Copy link" }).tap()
  await expect(sheet(a).getByRole("alert")).toHaveText("Couldn't copy the link. Press and hold the address above to copy it.")
  await expect(sheet(a).getByRole("button", { name: "Copied" })).toHaveCount(0)
})

test("with a mouse the button copies, even where the browser can share", async ({ device }) => {
  const a = await device()
  await stubSharing(a, { clipboard: false })
  await a.addInitScript(() => {
    const real = window.matchMedia.bind(window)
    window.matchMedia = (q) => real(q === "(pointer: coarse)" ? "not all" : q)
  })
  await publishDemo(a)
  await reopen(a)
  await sheet(a).getByRole("button", { name: "Copy link" }).tap()
  await expect(sheet(a).getByRole("alert")).toHaveText("Couldn't copy the link. Select the address above to copy it.")
  expect(await shared(a)).toEqual([])
})

test("a double tap on Publish publishes once and doesn't open the share sheet", async ({ device }) => {
  const a = await device()
  await stubSharing(a)
  let publishes = 0
  a.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/publish")) publishes++
  })
  await openList(a)
  await openPost(a, "Welcome")
  await publishButton(a).tap()
  await sheet(a).getByLabel("Blog name").fill("Slow Notes")
  await sheet(a).getByLabel("Address").fill("amy")
  await sheet(a).getByRole("button", { name: "Create blog" }).tap()
  const button = sheet(a).locator(".publish-actions .primary-btn")
  await expect(button).toHaveText("Publish")
  // A late second tap, made in the page the moment the button turns into Share.
  await button.evaluate((el) => {
    const late = new MutationObserver(() => {
      if (el.textContent !== "Share") return
      late.disconnect()
      ;(el as HTMLButtonElement).click()
      el.setAttribute("data-tapped-late", "")
    })
    late.observe(el, { childList: true, characterData: true, subtree: true })
  })
  // And a quick one, while it is still working. Raw touches: a locator would wait for the button.
  const box = (await button.boundingBox())!
  await a.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
  await a.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
  await expect(button).toHaveAttribute("data-tapped-late", "")
  expect(publishes).toBe(1)
  expect(await shared(a)).toEqual([])
})

test("reopening a published post offers to pass the link on", async ({ device }) => {
  const a = await device()
  await publishDemo(a)
  await reopen(a)
  await expect(sheet(a).locator(".publish-status")).toHaveText("Published just now. Readers see the latest version.")
  await expect(sheet(a).getByRole("button", { name: /^(Share|Copy link)$/ })).toBeEnabled()
  await expect(sheet(a).getByRole("link", { name: /^View post: / })).toHaveAttribute("href", /\/@amy\/welcome-to-pocketpress$/)
})

test("a new theme asks to be published, and putting it back offers Share again", async ({ device }) => {
  const a = await device()
  await stubSharing(a)
  await publishDemo(a)
  await options(a).tap()
  await sheet(a).getByRole("radio", { name: "Night" }).tap()
  await expect(sheet(a).getByRole("button", { name: "Publish changes" })).toBeVisible()
  await expect(sheet(a).locator(".publish-status")).toHaveText("Published just now. Your new options aren't live yet.")
  await expect(sheet(a).getByRole("button", { name: "Share", exact: true })).toHaveCount(0)
  await sheet(a).getByRole("radio", { name: /blog's/i }).tap()
  await expect(sheet(a).getByRole("button", { name: "Share", exact: true })).toBeVisible()
  await expect(sheet(a).locator(".publish-status")).toHaveText("It's live on Slow Notes.")
})

test("focus stays on the button after publishing from the keyboard", async ({ device }) => {
  const a = await device()
  await stubSharing(a, { share: "none" })
  await openList(a)
  await openPost(a, "Welcome")
  await publishButton(a).tap()
  await sheet(a).getByLabel("Blog name").fill("Slow Notes")
  await sheet(a).getByLabel("Address").fill("amy")
  await sheet(a).getByRole("button", { name: "Create blog" }).tap()
  const publish = sheet(a).getByRole("button", { name: "Publish", exact: true })
  await publish.focus()
  await a.keyboard.press("Enter")
  await expect(sheet(a).getByRole("button", { name: "Copy link" })).toBeFocused()
})
