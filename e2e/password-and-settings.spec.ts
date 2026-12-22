import { expect, openList, test } from "./fixtures.ts"
import { connectMcp } from "./mcp.ts"

test("create an account with a password, confirm the email, then sign in with the password", async ({ device }) => {
  const a = await device(null)
  await a.goto("/")
  await a.getByRole("button", { name: "Create an account" }).click()
  await expect(a.getByRole("heading", { name: "Create account" })).toBeVisible()
  await a.getByLabel("Email").fill("New@Example.com")
  await a.getByLabel("Password").fill("a long enough password")
  await a.getByRole("button", { name: "Create account" }).click()
  await expect(a.getByRole("heading", { name: "Confirm your email" })).toBeVisible()
  await a.getByRole("link", { name: "Confirm email and sign in" }).click()
  // The link only works with the password that was chosen, so nobody can set one for someone else.
  await expect(a.getByRole("heading", { name: "Finish with your password" })).toBeVisible()
  await a.getByLabel("Password").fill("a long enough password")
  await a.getByRole("button", { name: "Finish" }).click()
  await expect(a.locator(".account-email")).toHaveText("Signed in as new@example.com")

  // A second device, no link: just the password.
  const b = await device(null)
  await b.goto("/")
  await b.getByRole("button", { name: "Sign in with a password" }).click()
  await b.getByLabel("Email").fill("new@example.com")
  await b.getByLabel("Password").fill("a long enough password")
  await b.getByRole("button", { name: "Sign in", exact: true }).click()
  await expect(b.locator(".account-email")).toHaveText("Signed in as new@example.com")
})

test("a wrong password says so, and a short one is caught before sending", async ({ device, allowErrors }) => {
  allowErrors(/status of 401/)
  const a = await device(null)
  await a.goto("/")
  await a.getByRole("button", { name: "Create an account" }).click()
  await a.getByLabel("Email").fill("pw@example.com")
  await a.getByLabel("Password").fill("short")
  await a.getByRole("button", { name: "Create account" }).click()
  // The browser stops it: still on the form.
  await expect(a.getByRole("heading", { name: "Create account" })).toBeVisible()
  await a.getByLabel("Password").fill("long enough pw")
  await a.getByRole("button", { name: "Create account" }).click()
  await a.getByRole("link", { name: "Confirm email and sign in" }).click()
  await a.getByLabel("Password").fill("some other password")
  await a.getByRole("button", { name: "Finish" }).click()
  await expect(a.locator(".form-error")).toHaveText("That isn't the password you chose. Try again.")
  await a.getByLabel("Password").fill("long enough pw")
  await a.getByRole("button", { name: "Finish" }).click()
  await expect(a.locator(".account-email")).toBeVisible()

  const b = await device(null)
  await b.goto("/")
  await b.getByRole("button", { name: "Sign in with a password" }).click()
  await b.getByLabel("Email").fill("pw@example.com")
  await b.getByLabel("Password").fill("not the password")
  await b.getByRole("button", { name: "Sign in", exact: true }).click()
  await expect(b.locator(".form-error")).toHaveText("Wrong email or password.")
})

test("AI can be switched off in settings: assistants disappear and are turned away", async ({ device, server }) => {
  const a = await device()
  await openList(a)
  await a.getByRole("button", { name: "Assistants" }).click()
  await a.getByLabel("Name").fill("Claude")
  await a.getByRole("button", { name: "Create access token" }).click()
  const token = (await a.getByTestId("new-token").innerText()).trim()
  const mcp = await connectMcp(server.url, token)
  expect(((await mcp.tool!("list_posts")).data as { total: number }).total).toBeGreaterThan(0)

  await a.getByRole("button", { name: "‹ Posts" }).click()
  await a.locator(".account-email").click()
  await a.getByRole("button", { name: /^Settings/ }).click()
  const toggle = a.getByRole("switch", { name: /AI assistants/ })
  await expect(toggle).toBeChecked()
  await toggle.click()
  await expect(toggle).not.toBeChecked()

  // Gone from the list footer and the account page.
  await a.getByRole("button", { name: "‹ Back" }).click()
  await expect(a.getByRole("button", { name: "Assistants" })).toHaveCount(0)
  await a.locator(".account-email").click()
  await expect(a.getByRole("button", { name: /^Assistants/ })).toHaveCount(0)

  // And the assistant is refused until it's back on.
  const off = await fetch(`${server.url}/mcp`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{}" })
  expect(off.status).toBe(401)

  // It sticks across a reload.
  await a.reload()
  await a.getByRole("button", { name: /^Settings/ }).click()
  await expect(a.getByRole("switch", { name: /AI assistants/ })).not.toBeChecked()
  await a.getByRole("switch", { name: /AI assistants/ }).click()
  await a.getByRole("button", { name: "‹ Back" }).click()
  await expect(a.getByRole("button", { name: "Assistants" })).toBeVisible()
  expect(((await (await connectMcp(server.url, token)).tool!("list_posts")).data as { total: number }).total).toBeGreaterThan(0)
})
