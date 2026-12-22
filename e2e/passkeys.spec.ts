import type { CDPSession, Page } from "@playwright/test"
import { expect, test } from "./fixtures.ts"

/** Give a phone a fingerprint sensor that says yes on its own (Chromium's virtual authenticator). */
const authenticator = async (page: Page) => {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send("WebAuthn.enable")
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true }
  })
  return { cdp, authenticatorId }
}
const credentials = async ({ cdp, authenticatorId }: { cdp: CDPSession; authenticatorId: string }) =>
  (await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials

/** Browsers don't allow passkeys at an IP address, so these tests use the server's other name. */
const home = (server: { url: string }) => server.url.replace("127.0.0.1", "localhost")

const signInByLink = async (page: Page, url: string, email: string) => {
  await page.goto(url)
  await page.getByLabel("Email").fill(email)
  await page.getByRole("button", { name: "Send sign-in link" }).click()
  await page.getByRole("link", { name: "Open sign-in link" }).click()
  await expect(page.locator(".account-email")).toHaveText(`Signed in as ${email}`)
}
const signOut = async (page: Page, url: string) => {
  await page.goto(`${url}/?view=account`)
  await page.getByRole("button", { name: "Sign out" }).click()
  await page.getByRole("dialog", { name: "Sign out?" }).getByRole("button", { name: "Sign out" }).click()
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible()
}

test("add a passkey, sign in with it here and on a phone it synced to, then remove it", async ({ device, server, allowErrors }) => {
  allowErrors(/status of 409/)
  const url = home(server)
  const a = await device(null)
  const sensor = await authenticator(a)
  await signInByLink(a, url, "amy@example.com")
  await a.goto(`${url}/?view=settings`)
  await expect(a.getByLabel("Name for a new passkey")).toHaveValue("iPhone")
  await a.getByLabel("Name for a new passkey").fill("Amy's phone")
  await a.getByRole("button", { name: "Add a passkey" }).click()
  await expect(a.locator(".token-name")).toHaveText(["Amy's phone"])
  await expect(a.locator(".token-list .post-meta")).toContainText("never used")
  // One device, one passkey.
  await a.getByRole("button", { name: "Add a passkey" }).click()
  await expect(a.getByRole("alert")).toHaveText("This device already has a passkey for your account.")
  const [credential] = await credentials(sensor)
  expect(await credentials(sensor)).toHaveLength(1)

  // No email typed: the passkey says who it is.
  await signOut(a, url)
  await a.getByRole("button", { name: "Sign in with a passkey" }).click()
  await expect(a.locator(".account-email")).toHaveText("Signed in as amy@example.com")

  // A password manager carries it to another phone.
  const b = await device(null)
  const other = await authenticator(b)
  await other.cdp.send("WebAuthn.addCredential", { authenticatorId: other.authenticatorId, credential: { ...credential!, signCount: 100 } })
  await b.goto(url)
  await b.getByRole("button", { name: "Sign in with a passkey" }).click()
  await expect(b.locator(".account-email")).toHaveText("Signed in as amy@example.com")

  // Removed on one phone, it no longer signs in on the other.
  await a.goto(`${url}/?view=settings`)
  await expect(a.locator(".token-list .post-meta")).toContainText("last used")
  await a.getByRole("button", { name: "Remove Amy's phone" }).click()
  await a.getByRole("dialog", { name: "Remove “Amy's phone”?" }).getByRole("button", { name: "Remove" }).click()
  await expect(a.locator(".token-name")).toHaveCount(0)
  await signOut(b, url)
  await b.getByRole("button", { name: "Sign in with a passkey" }).click()
  await expect(b.locator(".form-error")).toHaveText("That passkey didn't work. Try again, or sign in another way.")
})

test("a phone with no passkey says so and leaves the other ways in", async ({ device, server }) => {
  const a = await device(null)
  await authenticator(a)
  await a.goto(home(server))
  await a.getByRole("button", { name: "Sign in with a passkey" }).click()
  await expect(a.locator(".form-error")).toHaveText("No passkey was used. Try again when you're ready.")
  await expect(a.getByRole("button", { name: "Send sign-in link" })).toBeEnabled()
})

test("where browsers don't allow passkeys, the app doesn't offer them", async ({ device }) => {
  const a = await device(null)
  await a.goto("/")
  await expect(a.getByRole("button", { name: "Send sign-in link" })).toBeVisible()
  await expect(a.getByRole("button", { name: "Sign in with a passkey" })).toHaveCount(0)
})
