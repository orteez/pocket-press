import { expect, test } from "./fixtures.ts"

test("a visitor sees what PocketPress is before the sign-in form", async ({ device }) => {
  const a = await device(null)
  await a.goto("/")
  await expect(a.getByRole("heading", { level: 1 })).toHaveText("Write on your phone. Keep every version.")
  await expect(a.locator(".hero-points li")).toHaveCount(4)
  await expect(a.getByRole("heading", { name: "Sign in" })).toBeVisible()
  // The form is still the way in.
  await a.getByLabel("Email").fill("visitor@example.com")
  await a.getByRole("button", { name: "Send sign-in link" }).click()
  // Once a link is sent the page is just about that.
  await expect(a.getByRole("heading", { name: "Your sign-in link" })).toBeVisible()
  await expect(a.locator(".hero")).toHaveCount(0)
})
