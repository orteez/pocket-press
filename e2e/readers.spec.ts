import { expect, openList, openPost, test } from "./fixtures.ts"

test("the writer finds reader counts on their own screen, not on the posts list", async ({ device, server }) => {
  const a = await device()
  await openList(a)
  await openPost(a, "Welcome")
  await a.locator(".topbar").getByRole("button", { name: "Publish" }).tap()
  const sheet = a.getByRole("dialog", { name: "Publish" })
  await sheet.getByLabel("Blog name").fill("Slow Notes")
  await sheet.getByLabel("Address").fill("amy")
  await sheet.getByRole("button", { name: "Create blog" }).tap()
  await sheet.getByRole("button", { name: "Publish", exact: true }).tap()
  await expect(sheet.locator(".publish-status")).toContainText("Readers see the latest version")

  const reader = await device(null)
  await reader.goto(`${server.url}/@amy/welcome-to-pocketpress`, { referer: "https://news.example/story" })
  await expect(reader.locator("h1")).toHaveText("Welcome to PocketPress")

  await a.goto("/?view=blog")
  await a.getByRole("button", { name: "Reader counts" }).tap()
  await expect(a.locator(".readers-total")).toHaveText("About 1 view in the last 30 days.")
  await a.locator(".readers summary", { hasText: "Welcome to PocketPress" }).tap()
  await expect(a.locator(".readers details").getByRole("list", { name: "Where readers came from" })).toHaveText("news.example1")
  await expect(a.locator(".readers a")).toHaveCount(0)

  await a.getByRole("button", { name: "‹ Blog" }).tap()
  await expect(a.getByRole("heading", { name: "Your blog" })).toBeVisible()
  await openList(a)
  await expect(a.locator("main")).not.toContainText(/\bviews?\b/)
})
