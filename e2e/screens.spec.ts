import { backToList, expect, openList, openPost, swipeElement, test } from "./fixtures.ts"

test("a double tap on New post makes one post", async ({ device }) => {
  const a = await device()
  await openList(a)
  await a.locator(".new-post").dblclick()
  await a.locator(".title-input").waitFor()
  await backToList(a)
  await a.goto("/")
  // The empty draft that was opened is thrown away; a second one nobody opened must not be left behind.
  await expect(a.locator(".post-title")).toHaveText(["Welcome to PocketPress"])
})

test("the archive isn't emptied by a tag filter from the main list", async ({ device }) => {
  const a = await device()
  await openList(a)
  await openPost(a, "Welcome")
  const input = a.getByLabel("Add a tag")
  await input.fill("tea")
  await input.press("Enter")
  await backToList(a)
  await a.getByRole("button", { name: "+ New post" }).click()
  await a.locator(".title-input").fill("Other")
  await backToList(a)
  await swipeElement(a, a.locator(".posts-list li", { hasText: "Other" }).locator(".post-slide"), -200)
  await expect(a.locator(".post-title")).toHaveText(["Welcome to PocketPress"])
  await a.getByRole("button", { name: "#tea", exact: true }).click()
  await a.getByRole("button", { name: "Archived (1)" }).click()
  await expect(a.locator(".post-title")).toHaveText(["Other"])
})

test("'just now' moves on while a screen stays open", async ({ device }) => {
  const a = await device()
  await a.clock.install()
  await openList(a)
  await expect(a.locator(".post-meta").first()).toContainText("just now")
  await a.clock.fastForward("05:10")
  await expect(a.locator(".post-meta").first()).toContainText("5 min ago")
})

test("assistants offline shows the problem, not an endless Loading", async ({ device }) => {
  const a = await device()
  await openList(a)
  await a.route("**/api/tokens*", (r) => r.abort())
  await a.goto("/?view=assistants")
  await expect(a.getByRole("alert")).toContainText("Can't reach the server")
  await expect(a.locator(".loading-note")).toHaveCount(0)
})
