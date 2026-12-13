import { apiAs, backToList, block, expect, openList, openPost, test, typeAtEnd, type Device, confirmSheet } from "./fixtures.ts"

const publishButton = (page: Device) => page.locator(".topbar").getByRole("button", { name: "Publish" })
const sheet = (page: Device) => page.getByRole("dialog", { name: "Publish" })

/** Open the demo post's publish sheet and create a blog from it. */
const publishDemo = async (page: Device) => {
  await openList(page)
  await openPost(page, "Welcome")
  await publishButton(page).tap()
  await sheet(page).getByLabel("Blog name").fill("Slow Notes")
  await sheet(page).getByLabel("Address").fill("amy")
  await sheet(page).getByRole("button", { name: "Create blog" }).tap()
  await sheet(page).getByRole("button", { name: "Publish", exact: true }).tap()
  await expect(sheet(page).locator(".publish-status")).toContainText("Readers see the latest version")
}

test("publishing puts the chosen versions on the blog", async ({ device, server }) => {
  const a = await device()
  await publishDemo(a)
  await expect(sheet(a).locator(".publish-link")).toHaveText(/\/@amy\/welcome-to-pocketpress ↗$/)
  await expect(sheet(a).getByRole("button", { name: "Up to date" })).toBeDisabled()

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
  await sheet(a).getByRole("button", { name: "Up to date" }).waitFor()
  await a.keyboard.press("Escape")
  await typeAtEnd(a, "b_help", " A late addition.")

  const reader = await device(null)
  await reader.goto(`${server.url}/@amy/welcome-to-pocketpress`)
  await expect(reader.locator("article")).not.toContainText("A late addition.")

  await publishButton(a).tap()
  await expect(sheet(a).locator(".publish-status")).toContainText("changes readers don't see yet")
  await sheet(a).getByRole("button", { name: "Publish changes" }).tap()
  await expect(sheet(a).locator(".publish-status")).toContainText("Readers see the latest version")
  await reader.reload()
  await expect(reader.locator("article")).toContainText("A late addition.")
})

test("unpublishing takes the post down", async ({ device, server }) => {
  const a = await device()
  await publishDemo(a)
  await sheet(a).getByRole("button", { name: "Unpublish" }).tap()
  await confirmSheet(a, "Take down")
  await expect(sheet(a).locator(".publish-status")).toContainText("Not published")
  const res = await (await device(null)).goto(`${server.url}/@amy/welcome-to-pocketpress`)
  expect(res!.status()).toBe(404)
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
  await expect(a.locator(".lede a")).toHaveText(/\/@night-owl$/)
  expect((await api("/blog")).body).toMatchObject({ handle: "night-owl", title: "Night Notes", themeId: "night" })

  // A reserved address is refused before it's sent.
  await a.getByLabel("Address").fill("www")
  await a.getByRole("button", { name: "Save" }).tap()
  await expect(a.locator(".form-error")).toContainText("reserved")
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
  await expect(sheet(a).locator(".publish-status")).toContainText("Readers see the latest version")

  const reader = await device(null)
  await reader.goto(`${server.url}/@amy/welcome-to-pocketpress`)
  await reader.getByRole("link", { name: "#tea" }).click()
  await expect(reader).toHaveURL(`${server.url}/@amy/tags/tea`)
  await expect(reader.locator("h1")).toHaveText("#tea")
  await expect(reader.locator(".post-link")).toHaveText(["Welcome to PocketPress"])
})
