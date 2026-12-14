import { expect, openList, openPost, test, typeAtEnd, backToList, type Device } from "./fixtures.ts"
import { readFile } from "node:fs/promises"

const publishButton = (page: Device) => page.locator(".topbar").getByRole("button", { name: "Publish" })
const sheet = (page: Device) => page.getByRole("dialog", { name: "Publish" })

test("the account page shows who's signed in and what they've written", async ({ device }) => {
  const a = await device("ada@example.com")
  await openList(a)
  await a.locator(".account-link").click()
  await expect(a.locator(".profile-email")).toHaveText("ada@example.com")
  await expect(a.locator(".profile-meta")).toContainText("Member since")
  // The demo post is the only one; nothing is published or archived yet.
  const stat = (label: string) => a.locator(".stat", { hasText: label }).locator(".stat-value")
  await expect(stat("post")).toHaveText("1")
  await expect(stat("published")).toHaveText("0")
  await expect(stat("archived")).toHaveText("0")
  await expect(stat("words")).not.toHaveText("0")
  await expect(a.locator(".account-note").first()).toContainText("Connected")
  // Links out.
  await a.getByRole("button", { name: /^Blog/ }).click()
  await expect(a.getByRole("heading", { name: "Your blog" })).toBeVisible()
})

test("everything written can be exported as Markdown", async ({ device }) => {
  const a = await device()
  await openList(a)
  await a.goto("/?view=account")
  const download = a.waitForEvent("download")
  await a.getByRole("button", { name: "Export Markdown" }).click()
  const file = await download
  expect(file.suggestedFilename()).toMatch(/^pocketpress-\d{4}-\d{2}-\d{2}\.md$/)
  const text = await readFile((await file.path())!, "utf8")
  expect(text).toContain("# Welcome to PocketPress")
  expect(text).toContain("I used to treat mornings as a race.")
  expect(text).toContain("> Nothing is so urgent that it can't wait for the kettle.")
})

test("the blog page shows its addresses, numbers and what's published, and flags edits since", async ({ device }) => {
  const a = await device()
  await openList(a)
  await openPost(a, "Welcome")
  await publishButton(a).tap()
  await sheet(a).getByLabel("Blog name").fill("Slow Notes")
  await sheet(a).getByLabel("Address").fill("amy")
  await sheet(a).getByRole("button", { name: "Create blog" }).tap()
  await sheet(a).getByRole("button", { name: "Publish", exact: true }).tap()
  await expect(sheet(a).locator(".publish-status")).toContainText("Readers see the latest version")
  await a.keyboard.press("Escape")
  await backToList(a)

  await a.getByRole("button", { name: "Blog", exact: true }).click()
  await expect(a.locator(".info-url").first()).toHaveText(/\/@amy$/)
  await expect(a.locator(".info-url").nth(1)).toHaveText(/\/@amy\/feed\.xml$/)
  await expect(a.locator(".stat", { hasText: "live" }).locator(".stat-value")).toHaveText("1")
  await expect(a.locator(".published-list li")).toHaveText([/Welcome to PocketPress/])
  await expect(a.locator(".post-badge.is-edits")).toHaveCount(0)

  // Edit the post and come back: the blog says the live copy is behind.
  await a.getByRole("button", { name: "‹ Posts" }).click()
  await openPost(a, "Welcome")
  const id = await a.locator(".pp-block").first().getAttribute("data-block-id")
  await typeAtEnd(a, id!, " More.")
  await expect(a.locator(".topbar .sync-dot")).toHaveClass(/is-online/)
  await backToList(a)
  await a.getByRole("button", { name: "Blog", exact: true }).click()
  await expect(a.locator(".post-badge.is-edits")).toHaveText("Unpublished edits")
})
