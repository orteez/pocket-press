import { apiAs, backToList, expect, openList, openPost, test, confirmSheet } from "./fixtures.ts"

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
  await confirmSheet(a, "Delete")
  await expect(a.locator(".posts-empty")).toBeVisible()
  await expect.poll(async () => (await api<Array<Summary>>("/posts")).body).toEqual([])
})

test("cancelling a delete keeps the post", async ({ device, server }) => {
  const a = await device()
  const api = apiAs(server, a)
  await openList(a)
  await a.getByRole("button", { name: "Archive Welcome to PocketPress" }).dispatchEvent("click")
  await a.getByRole("button", { name: "Archived (1)" }).click()
  await a.getByRole("button", { name: "Delete Welcome to PocketPress" }).click()
  await confirmSheet(a, "Cancel")
  await expect(a.locator(".post-title")).toHaveText(["Welcome to PocketPress"])
  expect((await api<Array<Summary>>("/posts")).body).toHaveLength(1)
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
