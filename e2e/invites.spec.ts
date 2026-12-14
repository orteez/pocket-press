import { devices, expect, test, type Browser } from "@playwright/test"
import { TestServer } from "./server.ts"

const BOSS = "boss@example.com"

const phone = async (browser: Browser, server: TestServer) => {
  const { defaultBrowserType: _, ...d } = devices["iPhone 14"]
  const context = await browser.newContext({ ...d, baseURL: server.url })
  return { page: await context.newPage(), context }
}

test("invite only: strangers are turned away, an admin invites someone, and they can join", async ({ browser }) => {
  const server = await TestServer.start({ SIGNUPS: "invite", ADMIN_EMAILS: BOSS })
  const contexts: Array<{ close: () => Promise<void> }> = []
  try {
    // A stranger sees it's invite only, and is refused (with a 403 the browser logs).
    const stranger = await phone(browser, server)
    contexts.push(stranger.context)
    await stranger.page.goto("/")
    await expect(stranger.page.getByRole("note")).toContainText("invite only")
    await stranger.page.getByLabel("Email").fill("friend@example.com")
    await stranger.page.getByRole("button", { name: "Send sign-in link" }).click()
    await expect(stranger.page.locator(".form-error")).toContainText("by invitation")

    // The admin signs in and invites them.
    const boss = await phone(browser, server)
    contexts.push(boss.context)
    await boss.page.goto("/")
    await boss.page.getByLabel("Email").fill(BOSS)
    await boss.page.getByRole("button", { name: "Send sign-in link" }).click()
    await boss.page.getByRole("link", { name: "Open sign-in link" }).click()
    await boss.page.locator(".account-email").click()
    await boss.page.getByRole("button", { name: /^Invites/ }).click()
    await boss.page.getByLabel("Email to invite").fill("friend@example.com")
    await boss.page.getByRole("button", { name: "Invite", exact: true }).click()
    await expect(boss.page.getByRole("status")).toContainText("friend@example.com is invited")
    await expect(boss.page.locator(".invite-list")).toContainText("Pending")

    // Now the same sign-in works, and doesn't show an Invites row to a non-admin.
    await stranger.page.getByRole("button", { name: "Send sign-in link" }).click()
    await stranger.page.getByRole("link", { name: "Open sign-in link" }).click()
    await expect(stranger.page.locator(".account-email")).toHaveText("Signed in as friend@example.com")
    await stranger.page.locator(".account-email").click()
    await expect(stranger.page.getByRole("button", { name: /^Settings/ })).toBeVisible()
    await expect(stranger.page.getByRole("button", { name: /^Invites/ })).toHaveCount(0)

    // The admin's list now shows them as joined.
    await boss.page.reload()
    await expect(boss.page.locator(".invite-list")).toContainText("Joined")
  } finally {
    for (const c of contexts) await c.close()
    await server.stop()
  }
})
