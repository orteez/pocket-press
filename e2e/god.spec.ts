import { devices, expect, test, type Browser } from "@playwright/test"
import { TestServer } from "./server.ts"

const OWNER = "owner@example.com"

const phone = async (browser: Browser, server: TestServer) => {
  const { defaultBrowserType: _, ...d } = devices["iPhone 14"]
  const context = await browser.newContext({ ...d, baseURL: server.url, reducedMotion: "reduce" })
  return { page: await context.newPage(), context }
}

const signIn = async (page: import("@playwright/test").Page, email: string) => {
  await page.goto("/")
  await page.getByLabel("Email").fill(email)
  await page.getByRole("button", { name: "Send sign-in link" }).click()
  await page.getByRole("link", { name: "Open sign-in link" }).click()
  await expect(page.locator(".account-email")).toBeVisible()
}

test("the owner views an account read-only, can't change it, and leaves cleanly", async ({ browser }) => {
  const server = await TestServer.start({ SUPER_ADMIN_EMAILS: OWNER })
  const contexts: Array<{ close: () => Promise<void> }> = []
  try {
    // A writer with a post of their own.
    const amy = await phone(browser, server)
    contexts.push(amy.context)
    await signIn(amy.page, "amy@example.com")
    await amy.page.getByRole("button", { name: "+ New post" }).click()
    await amy.page.locator(".title-input").fill("Amy's private draft")
    await expect.poll(async () => (await server.api<Array<{ title: string }>>("/posts", { headers: { cookie: await cookie(amy.page) } })).body.map((p) => p.title)).toContain("Amy's private draft")

    // The owner opens God mode from Account, finds her, and confirms.
    const boss = await phone(browser, server)
    contexts.push(boss.context)
    await signIn(boss.page, OWNER)
    await boss.page.locator(".account-email").click()
    await boss.page.getByRole("button", { name: /^God mode/ }).click()
    await boss.page.getByLabel("Find an account").fill("amy")
    const row = boss.page.locator(".user-row", { hasText: "amy@example.com" })
    await row.getByRole("button", { name: "View as" }).click()
    await row.getByRole("button", { name: "View, read-only" }).click()

    // Her list, with the banner, and nothing to write with.
    await expect(boss.page.locator(".ghost-banner")).toContainText("Viewing amy@example.com")
    await expect(boss.page.locator(".post-title", { hasText: "Amy's private draft" })).toBeVisible()
    await expect(boss.page.getByRole("button", { name: "+ New post" })).toHaveCount(0)
    await boss.page.locator(".post-title", { hasText: "Amy's private draft" }).click()
    await expect(boss.page.locator(".title-input")).toHaveValue("Amy's private draft")
    await expect(boss.page.locator(".title-input")).toHaveAttribute("readonly", "")
    await expect(boss.page.locator(".ProseMirror")).toHaveAttribute("contenteditable", "false")
    // The server refuses writes through this session, whatever the page does.
    const refused = await boss.page.evaluate(async () => (await fetch("/api/posts/zzz/sync", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ order: [], ops: [] }) })).status)
    expect(refused).toBe(403)
    // The account page doesn't offer sign-out or delete, and no God mode (a ghost isn't the owner).
    await boss.page.goBack()
    await boss.page.locator(".account-email").click()
    await expect(boss.page.getByRole("button", { name: "Delete my account…" })).toHaveCount(0)
    await expect(boss.page.getByRole("button", { name: "Sign out" })).toHaveCount(0)
    await expect(boss.page.getByRole("button", { name: /^God mode/ })).toHaveCount(0)

    // Exit: back as the owner, and the view leaves nothing behind.
    await boss.page.locator(".ghost-banner").getByRole("button", { name: "Exit" }).click()
    await expect(boss.page.getByRole("heading", { name: "God mode" })).toBeVisible()
    await expect(boss.page.locator(".ghost-banner")).toHaveCount(0)
    expect(await boss.page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name))).not.toContain("pocketpress:ghost~amy@example.com")
    expect(await boss.page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name).filter((n) => /ghost/.test(n ?? "")))).toEqual([])
    await expect(boss.page.locator(".audit-list")).toContainText("owner@example.com started viewing amy@example.com")
    await expect(boss.page.locator(".audit-list")).toContainText("stopped viewing amy@example.com")

    // Amy is untouched and was never signed out.
    await amy.page.goto("/")
    await expect(amy.page.locator(".post-title", { hasText: "Amy's private draft" })).toBeVisible()
  } finally {
    for (const c of contexts) await c.close()
    await server.stop()
  }
})

test("only the owner sees God mode; an admin doesn't", async ({ browser }) => {
  const server = await TestServer.start({ SUPER_ADMIN_EMAILS: OWNER, ADMIN_EMAILS: "admin@example.com" })
  const admin = await phone(browser, server)
  try {
    await signIn(admin.page, "admin@example.com")
    await admin.page.locator(".account-email").click()
    await expect(admin.page.getByRole("button", { name: /^Reports/ })).toBeVisible()
    await expect(admin.page.getByRole("button", { name: /^God mode/ })).toHaveCount(0)
  } finally {
    await admin.context.close()
    await server.stop()
  }
})

const cookie = async (page: import("@playwright/test").Page) => {
  const c = (await page.context().cookies()).find((x) => x.name === "pp_session")
  return `pp_session=${c!.value}`
}
