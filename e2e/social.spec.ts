import { devices, expect, test as base } from "@playwright/test"
import { generateKeyPairSync } from "node:crypto"
import { OidcMock } from "./oidc-mock.ts"
import { TestServer } from "./server.ts"

const test = base.extend<{ mock: OidcMock; server: TestServer }>({
  mock: async ({}, use) => {
    const mock = await OidcMock.start()
    await use(mock)
    await mock.stop()
  },
  server: async ({ mock }, use) => {
    const server = await TestServer.start({
      GOOGLE_CLIENT_ID: "client-1", GOOGLE_CLIENT_SECRET: mock.clientSecret, GOOGLE_ISSUER: mock.url, PUBLIC_URL: "$URL"
    })
    await use(server)
    await server.stop()
  }
})

const phone = async (browser: import("@playwright/test").Browser, server: TestServer) => {
  const { defaultBrowserType: _, ...d } = devices["iPhone 14"]
  const context = await browser.newContext({ ...d, baseURL: server.url })
  return { context, page: await context.newPage() }
}

test("continue with Google signs in, and is the same account as the emailed link", async ({ browser, server, mock }) => {
  const { context, page } = await phone(browser, server)
  await page.goto("/")
  await expect(page.getByRole("link", { name: "Continue with Google" })).toBeVisible()
  await expect(page.getByRole("link", { name: "Continue with Apple" })).toHaveCount(0)
  await page.getByRole("link", { name: "Continue with Google" }).click()
  await expect(page.locator(".account-email")).toHaveText("Signed in as amy@example.com")
  expect(page.url()).toBe(`${server.url}/`)

  const me = async (p: import("@playwright/test").Page) => ((await (await p.request.get("/api/auth/me")).json()) as { userId: string }).userId
  const viaGoogle = await me(page)
  await context.close()

  // The emailed link for the same address (any capitals) is the same account.
  const other = await phone(browser, server)
  await other.page.goto("/")
  await other.page.getByLabel("Email").fill("Amy@Example.com")
  await other.page.getByRole("button", { name: "Send sign-in link" }).click()
  await other.page.getByRole("link", { name: "Open sign-in link" }).click()
  await expect(other.page.locator(".account-email")).toHaveText("Signed in as amy@example.com")
  expect(await me(other.page)).toBe(viaGoogle)
  await other.context.close()
  void mock
})

test("a provider that hasn't verified the email says so and signs nobody in", async ({ browser, server, mock }) => {
  mock.user = { email: "amy@example.com", verified: false }
  const { context, page } = await phone(browser, server)
  await page.goto("/")
  await page.getByRole("link", { name: "Continue with Google" }).click()
  await expect(page.getByRole("status")).toContainText("isn't verified")
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible()
  expect(page.url()).toBe(`${server.url}/`)
  await context.close()
})

test("continue with Apple posts back and signs in", async ({ browser, mock }) => {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  mock.acceptSecret = (secret) => secret.split(".").length === 3 // the signature itself is checked in the API tests
  mock.user = { email: "bea@example.com", verified: "true" }
  const server = await TestServer.start({
    APPLE_CLIENT_ID: "com.example.web", APPLE_TEAM_ID: "TEAM123", APPLE_KEY_ID: "KEY123",
    APPLE_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), APPLE_ISSUER: mock.url, PUBLIC_URL: "$URL"
  })
  const { context, page } = await phone(browser, server)
  await page.goto("/")
  await expect(page.getByRole("link", { name: "Continue with Google" })).toHaveCount(0)
  if (process.env.SHOT_APPLE) await page.screenshot({ path: process.env.SHOT_APPLE })
  await page.getByRole("link", { name: "Continue with Apple" }).click()
  await expect(page.locator(".account-email")).toHaveText("Signed in as bea@example.com")
  await context.close()
  await server.stop()
})

test("without credentials there are no provider buttons", async ({ browser }) => {
  const server = await TestServer.start()
  const { context, page } = await phone(browser, server)
  await page.goto("/")
  await expect(page.getByLabel("Email")).toBeVisible()
  await expect(page.getByRole("link", { name: /Continue with/ })).toHaveCount(0)
  await context.close()
  await server.stop()
})
