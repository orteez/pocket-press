import { devices, type Browser } from "@playwright/test"
import { apiAs, expect, openList, signIn, test } from "./fixtures.ts"
import { TestServer } from "./server.ts"

test("the sign-in page links to the Terms and Privacy pages, which are the server's own", async ({ device }) => {
  const page = await device(null)
  await page.goto("/")
  await expect(page.locator(".legal-note")).toContainText("By continuing you agree to the Terms and Privacy Policy")
  await page.getByRole("link", { name: "Terms" }).click()
  // A real page from the server, not the app shell, even with the service worker installed.
  await expect(page.getByRole("heading", { name: "Terms of Service" })).toBeVisible()
  await expect(page.locator(".draft")).toContainText("not been reviewed by a lawyer")
  await page.goto("/privacy")
  await expect(page.getByRole("heading", { name: "Privacy Policy" })).toBeVisible()
})

test("the account page downloads everything the server holds", async ({ device, server }) => {
  const page = await device()
  await openList(page)
  await expect.poll(async () => (await apiAs(server, page)<Array<unknown>>("/posts")).body.length).toBeGreaterThan(0)
  await page.locator(".account-email").click()
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download everything we hold" }).click()])
  expect(file.suggestedFilename()).toMatch(/^pocketpress-account-\d{4}-\d{2}-\d{2}\.json$/)
  const text = await (await import("node:fs/promises")).readFile((await file.path())!, "utf8")
  const data = JSON.parse(text) as { account: { email: string }; posts: Array<unknown> }
  expect(data.account.email).toBe("writer@example.com")
  expect(data.posts.length).toBeGreaterThan(0)
})

test("deleting the account asks for the email, erases everything, and signs out", async ({ device, server }) => {
  const page = await device()
  await openList(page)
  await page.getByRole("button", { name: "+ New post" }).click()
  await page.locator(".title-input").fill("Gone soon")
  await expect.poll(async () => (await apiAs(server, page)<Array<{ title: string }>>("/posts")).body.map((p) => p.title)).toContain("Gone soon")
  await page.goBack()
  await page.locator(".account-email").click()

  await page.getByRole("button", { name: "Delete my account…" }).click()
  const confirm = page.getByRole("button", { name: "Delete everything" })
  await expect(confirm).toBeDisabled()
  await page.getByLabel(/^Type writer@example.com to confirm/).fill("someone@else.com")
  await expect(confirm).toBeDisabled()
  await page.getByLabel(/^Type writer@example.com to confirm/).fill("Writer@Example.com")
  await expect(confirm).toBeEnabled()
  await confirm.click()

  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible()
  // Nothing of it is left on the phone...
  expect(await page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name))).toEqual([])
  // ...or on the server: signing up again starts from nothing but the welcome post.
  await signIn(page, "writer@example.com")
  await expect(page.locator(".post-title")).toHaveText(["Welcome to PocketPress"])
  expect((await apiAs(server, page)<Array<{ title: string }>>("/posts")).body.map((p) => p.title)).not.toContain("Gone soon")
})

const phone = async (browser: Browser, server: TestServer) => {
  const { defaultBrowserType: _, ...d } = devices["iPhone 14"]
  const context = await browser.newContext({ ...d, baseURL: server.url, reducedMotion: "reduce" })
  return { page: await context.newPage(), context }
}

test("a reader reports a blog and an admin takes it down and puts it back", async ({ browser }) => {
  const BOSS = "boss@example.com"
  const server = await TestServer.start({ ADMIN_EMAILS: BOSS })
  const contexts: Array<{ close: () => Promise<void> }> = []
  try {
    // A writer with a published post.
    const amy = await phone(browser, server)
    contexts.push(amy.context)
    await signIn(amy.page, "amy@example.com")
    const api = apiAs(server, amy.page)
    await api("/blog", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ handle: "amy", title: "Slow Notes", description: "", themeId: "paper" }) })
    await expect.poll(async () => (await api<Array<{ postId: string; version: number }>>("/posts")).body.length).toBeGreaterThan(0)
    const [post] = (await api<Array<{ postId: string; version: number }>>("/posts")).body
    expect((await api(`/posts/${post!.postId}/publish`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedVersion: post!.version, themeId: null }) })).status).toBe(200)

    // A reader with no account follows the footer link and fills in the form.
    const reader = await phone(browser, server)
    contexts.push(reader.context)
    await reader.page.goto("/@amy")
    await reader.page.getByRole("link", { name: "Report" }).click()
    await expect(reader.page.getByRole("heading", { name: "Report a blog" })).toBeVisible()
    await expect(reader.page.getByLabel(/^Blog address/)).toHaveValue("amy")
    await reader.page.getByLabel("Details").fill("This copies my essay.")
    await reader.page.getByRole("button", { name: "Send report" }).click()
    await expect(reader.page.getByRole("heading", { name: "Thank you" })).toBeVisible()

    // The admin sees it, takes the blog down, and readers get a Gone page.
    const boss = await phone(browser, server)
    contexts.push(boss.context)
    await signIn(boss.page, BOSS)
    await boss.page.locator(".account-email").click()
    await boss.page.getByRole("button", { name: /^Reports/ }).click()
    const card = boss.page.locator(".report-card")
    await expect(card).toContainText("amy")
    await expect(card).toContainText("This copies my essay.")
    await card.getByRole("button", { name: "Take the blog down" }).click()
    await expect(card).toContainText("This blog is taken down.")
    expect((await fetch(`${server.url}/@amy`)).status).toBe(410)
    await reader.page.goto("/@amy")
    await expect(reader.page.locator("body")).toContainText("no longer available")

    await card.getByRole("button", { name: "Put the blog back" }).click()
    await expect(card).not.toContainText("This blog is taken down.")
    await card.getByRole("button", { name: "Mark handled" }).click()
    await expect(boss.page.getByText("Nothing waiting.")).toBeVisible()
    await reader.page.goto("/@amy")
    await expect(reader.page.locator("a.site-title")).toHaveText("Slow Notes")
  } finally {
    for (const c of contexts) await c.close()
    await server.stop()
  }
})

