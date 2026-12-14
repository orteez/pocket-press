import { devices, expect, test } from "@playwright/test"
import { TestServer } from "./server.ts"

const url = process.env.E2E_DATABASE_URL

/** Against a real database: a restart loses nothing and signs nobody out. Needs E2E_DATABASE_URL. */
test.skip(!url, "set E2E_DATABASE_URL to run against Postgres")

test("with Postgres, a server restart keeps the session and the posts", async ({ browser }) => {
  const server = await TestServer.start({ DATABASE_URL: url!, SIGNUPS: "open" })
  try {
    const { defaultBrowserType: _, ...phone } = devices["iPhone 14"]
    const context = await browser.newContext({ ...phone, baseURL: server.url })
    const page = await context.newPage()
    const email = `pg_${Date.now()}@example.com`
    await page.goto("/")
    await page.getByLabel("Email").fill(email)
    await page.getByRole("button", { name: "Send sign-in link" }).click()
    await page.getByRole("link", { name: "Open sign-in link" }).click()
    await expect(page.locator(".account-email")).toHaveText(`Signed in as ${email}`)
    // No test-mode banner: the server says its storage is Postgres.
    await expect(page.locator(".banner")).toHaveCount(0)
    await expect(page.locator(".post-title")).toHaveText(["Welcome to PocketPress"])
    const before = await page.evaluate(async () => (await (await fetch("/api/posts")).json()) as Array<{ postId: string }>)
    expect(before).toHaveLength(1)

    await server.restart()
    await page.reload()
    // Still signed in, with the same post on the server (not re-uploaded from the phone).
    await expect(page.locator(".account-email")).toHaveText(`Signed in as ${email}`)
    const after = await page.evaluate(async () => (await (await fetch("/api/posts")).json()) as Array<{ postId: string }>)
    expect(after.map((p) => p.postId)).toEqual(before.map((p) => p.postId))
    await context.close()
  } finally {
    await server.stop()
  }
})
