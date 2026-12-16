import { apiAs, expect, openList, openPost, swipeElement, test } from "./fixtures.ts"

interface Summary { postId: string; title: string; archived?: boolean }

const row = (page: import("@playwright/test").Page, title: string) => page.locator(".posts-list li", { hasText: title })

test("swiping a post left archives it, with an Undo", async ({ device, server }) => {
  const a = await device()
  const api = apiAs(server, a)
  await openList(a)
  await swipeElement(a, row(a, "Welcome").locator(".post-slide"), -200)
  await expect(a.locator(".posts-empty")).toHaveText("Everything is archived.")
  await expect(a.locator(".undo-bar")).toContainText("Archived “Welcome to PocketPress”")
  await expect.poll(async () => (await api<Array<Summary>>("/posts")).body[0]?.archived).toBe(true)

  await a.getByRole("button", { name: "Undo" }).click()
  await expect(a.locator(".post-title")).toHaveText(["Welcome to PocketPress"])
  await expect(a.locator(".undo-bar")).toHaveCount(0)
  await expect.poll(async () => (await api<Array<Summary>>("/posts")).body[0]?.archived ?? false).toBe(false)
})

test("a short drag springs back, and a swipe never opens the post", async ({ device }) => {
  const a = await device()
  await openList(a)
  await swipeElement(a, row(a, "Welcome").locator(".post-slide"), -40)
  await expect(a.locator(".post-title")).toHaveText(["Welcome to PocketPress"])
  await expect(a.locator(".title-input")).toHaveCount(0)
  await swipeElement(a, row(a, "Welcome").locator(".post-slide"), -200)
  await expect(a.locator(".title-input")).toHaveCount(0) // still on the list
})

test("archived posts live in the archive, where they can be restored", async ({ device }) => {
  const a = await device()
  await openList(a)
  await swipeElement(a, row(a, "Welcome").locator(".post-slide"), -200)
  await expect(a.locator(".posts-empty")).toBeVisible()
  await a.getByRole("button", { name: "Archived (1)" }).click()
  await expect(a.getByRole("heading", { name: "Archived" })).toBeVisible()
  await expect(a.locator(".post-title")).toHaveText(["Welcome to PocketPress"])
  await a.getByRole("button", { name: "Restore Welcome to PocketPress" }).click()
  // The archive is empty, so the list goes back to the main view with the post in it.
  await expect(a.getByRole("heading", { name: "Posts" })).toBeVisible()
  await expect(a.locator(".post-title")).toHaveText(["Welcome to PocketPress"])
})

test("archiving on one phone archives it on the other", async ({ device }) => {
  const a = await device()
  await openList(a)
  const b = await device()
  await openList(b)
  await expect(b.locator(".post-title")).toHaveText(["Welcome to PocketPress"])

  await swipeElement(a, row(a, "Welcome").locator(".post-slide"), -200)
  await expect(a.locator(".posts-empty")).toBeVisible()
  await expect.poll(async () => {
    await b.reload()
    await b.locator(".posts-list, .posts-empty").first().waitFor()
    return b.locator(".posts-empty").count()
  }, { timeout: 15000 }).toBe(1)
  await expect(b.getByRole("button", { name: "Archived (1)" })).toBeVisible()
})

test("an archived post can still be opened and edited", async ({ device }) => {
  const a = await device()
  await openList(a)
  await openPost(a, "Welcome")
  await a.getByRole("button", { name: "‹ Posts" }).click()
  await swipeElement(a, row(a, "Welcome").locator(".post-slide"), -200)
  await a.getByRole("button", { name: "Archived (1)" }).click()
  await a.locator(".post-open").click()
  await expect(a.locator(".title-input")).toHaveValue("Welcome to PocketPress")
})

test("archiving a second post keeps both archived, and the latest Undo works", async ({ device, server }) => {
  const a = await device()
  const api = apiAs(server, a)
  await openList(a)
  await a.getByRole("button", { name: "New post" }).click()
  await a.locator(".title-input").fill("Second")
  await a.getByRole("button", { name: /Posts/ }).first().click()
  await a.getByRole("button", { name: "Archive Welcome to PocketPress" }).dispatchEvent("click")
  await a.getByRole("button", { name: "Archive Second" }).dispatchEvent("click")
  await expect(a.locator(".undo-bar")).toContainText("Archived “Second”")
  await a.locator(".undo-bar button").click()
  await expect(a.locator(".post-title")).toHaveText(["Second"])
  await expect.poll(async () => (await api<Array<Summary>>("/posts")).body.filter((p) => p.archived).map((p) => p.title)).toEqual(["Welcome to PocketPress"])
})
