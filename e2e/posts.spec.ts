import { apiAs, backToList, expect, openList, openPost, test } from "./fixtures.ts"

interface Summary { postId: string; title: string; slug: string; excerpt: string }

test("first run seeds one demo post, on the first device only", async ({ device, server }) => {
  const a = await device()
  const api = apiAs(server, a)
  await openList(a)
  await expect(a.locator(".post-title")).toHaveText(["Welcome to PocketPress"])
  await expect.poll(async () => (await api<Array<Summary>>("/posts")).body.map((p) => p.slug)).toEqual(["welcome-to-pocketpress"])

  const b = await device()
  await openList(b)
  await expect(b.locator(".post-title")).toHaveText(["Welcome to PocketPress"])
  expect((await api<Array<Summary>>("/posts")).body).toHaveLength(1)
})

test("a new post gets a title, body, slug and excerpt", async ({ device, server }) => {
  const a = await device()
  const api = apiAs(server, a)
  await openList(a)
  await a.getByRole("button", { name: "+ New post" }).click()
  await a.locator(".title-input").fill("Morning pages, day one")
  await a.locator(".title-input").press("Enter")
  await a.keyboard.type("Woke early and wrote before checking anything.")
  await expect.poll(async () => (await api<Array<Summary>>("/posts")).body.find((p) => p.title.startsWith("Morning")))
    .toMatchObject({ slug: "morning-pages-day-one", excerpt: "Woke early and wrote before checking anything." })

  await backToList(a)
  const row = a.locator("li", { hasText: "Morning pages, day one" })
  await expect(row.locator(".post-excerpt")).toHaveText("Woke early and wrote before checking anything.")
  // Newest first.
  await expect(a.locator(".post-title").first()).toHaveText("Morning pages, day one")
})

test("an empty new post is thrown away on the way back", async ({ device, server }) => {
  const a = await device()
  const api = apiAs(server, a)
  await openList(a)
  await a.getByRole("button", { name: "+ New post" }).click()
  await a.locator(".title-input").waitFor()
  await backToList(a)
  await expect(a.locator(".post-title")).toHaveText(["Welcome to PocketPress"])
  expect((await api<Array<Summary>>("/posts")).body).toHaveLength(1)
})

test("a title change on one device shows up on another", async ({ device, server }) => {
  const a = await device()
  const api = apiAs(server, a)
  await openList(a)
  const b = await device()
  await openList(b)
  await openPost(b, "Welcome")
  await b.locator(".title-input").fill("Welcome, renamed")
  await expect.poll(async () => (await api<Array<Summary>>("/posts")).body[0]?.title).toBe("Welcome, renamed")

  await a.reload()
  await expect(a.locator(".post-title")).toHaveText(["Welcome, renamed"])
  await openPost(a, "Welcome, renamed")
  await expect(a.locator(".title-input")).toHaveValue("Welcome, renamed")
})

test("deleting a post removes it here and on the server, but only from the archive", async ({ device, server }) => {
  const a = await device()
  const api = apiAs(server, a)
  await openList(a)
  // The list itself has no Delete: a post is archived first, then deleted from the archive.
  await expect(a.getByRole("button", { name: "Delete Welcome to PocketPress" })).toHaveCount(0)
  await a.getByRole("button", { name: "Archive Welcome to PocketPress" }).dispatchEvent("click")
  await a.getByRole("button", { name: "Archived (1)" }).click()
  await a.getByRole("button", { name: "Delete Welcome to PocketPress" }).click()
  // Gone at once; the server hears about it when the Undo runs out.
  await expect(a.locator(".posts-empty")).toBeVisible()
  await expect(a.locator(".undo-bar")).toContainText("Deleted “Welcome to PocketPress”")
  await expect.poll(async () => (await api<Array<Summary>>("/posts")).body, { timeout: 15_000 }).toEqual([])
})

test("undoing a delete brings the post back and sends nothing", async ({ device, server }) => {
  const a = await device()
  const api = apiAs(server, a)
  await openList(a)
  await a.getByRole("button", { name: "Archive Welcome to PocketPress" }).dispatchEvent("click")
  await a.getByRole("button", { name: "Archived (1)" }).click()
  const deletes: string[] = []
  await a.route("**/api/**", (r) => (r.request().method() === "DELETE" ? (deletes.push(r.request().url()), r.continue()) : r.continue()))
  await a.getByRole("button", { name: "Delete Welcome to PocketPress" }).click()
  await expect(a.locator(".post-title")).toHaveCount(0)
  await a.getByRole("button", { name: "Undo" }).click()
  await expect(a.locator(".post-title")).toHaveText(["Welcome to PocketPress"])
  await a.waitForTimeout(7000) // longer than the toast
  await expect(a.locator(".post-title")).toHaveText(["Welcome to PocketPress"])
  expect((await api<Array<Summary>>("/posts")).body).toHaveLength(1)
  expect(deletes).toEqual([])
  await a.reload()
  await a.getByRole("button", { name: "Archived (1)" }).click()
  await expect(a.locator(".post-title")).toHaveText(["Welcome to PocketPress"])
})

test("leaving the list or hiding the page during the Undo window deletes exactly once", async ({ device, server }) => {
  const a = await device()
  const api = apiAs(server, a)
  await openList(a)
  await a.getByRole("button", { name: "Archive Welcome to PocketPress" }).dispatchEvent("click")
  await a.getByRole("button", { name: "Archived (1)" }).click()
  let deletes = 0
  await a.route("**/api/**", (r) => (r.request().method() === "DELETE" && deletes++, r.continue()))
  // A double tap lands both clicks before the row is gone.
  await a.getByRole("button", { name: "Delete Welcome to PocketPress" }).evaluate((el: HTMLElement) => { el.click(); el.click() })
  // Leaving the screen commits at once, without waiting for the toast.
  await a.getByRole("button", { name: "Blog" }).click()
  await expect.poll(async () => (await api<Array<Summary>>("/posts")).body, { timeout: 5000 }).toEqual([])
  await a.waitForTimeout(7000)
  expect(deletes).toBeLessThanOrEqual(1)
})

test("hiding the page during the Undo window commits the delete", async ({ device, server }) => {
  const a = await device()
  const api = apiAs(server, a)
  await openList(a)
  await a.getByRole("button", { name: "Archive Welcome to PocketPress" }).dispatchEvent("click")
  await a.getByRole("button", { name: "Archived (1)" }).click()
  await a.getByRole("button", { name: "Delete Welcome to PocketPress" }).click()
  await a.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true })
    document.dispatchEvent(new Event("visibilitychange"))
  })
  await expect.poll(async () => (await api<Array<Summary>>("/posts")).body, { timeout: 5000 }).toEqual([])
  await expect(a.locator(".undo-bar")).toHaveCount(0)
})

test("with the server unreachable the list still shows this device's posts", async ({ device }) => {
  const a = await device()
  await openList(a)
  await openPost(a, "Welcome")
  await backToList(a)
  await a.route("**/api/**", (r) => r.abort())
  await a.reload()
  await expect(a.locator(".post-title")).toHaveText(["Welcome to PocketPress"])
  await expect(a.locator(".banner")).toContainText("Can't reach the server")
})
