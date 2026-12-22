import { apiAs, expect, openList, openPost, signIn, test, confirmSheet } from "./fixtures.ts"
import { TestServer } from "./server.ts"

test("signing in shows the test-mode link and lands on the posts list", async ({ device }) => {
  const a = await device(null)
  await a.goto("/")
  await expect(a.getByRole("heading", { name: "Sign in" })).toBeVisible()
  await a.getByLabel("Email").fill("Me@Example.com")
  await a.getByRole("button", { name: "Send sign-in link" }).click()
  await expect(a.getByRole("heading", { name: "Your sign-in link" })).toBeVisible()
  await expect(a.getByRole("alert")).toContainText("Test mode: no email service")
  await a.getByRole("link", { name: "Open sign-in link" }).click()
  await expect(a.locator(".account-email")).toHaveText("Signed in as me@example.com")
  // The token is gone from the address bar.
  expect(new URL(a.url()).searchParams.has("signin")).toBe(false)
  await expect(a.locator(".post-title")).toHaveText(["Welcome to PocketPress"])
})

test("a sign-in link works once", async ({ device, allowErrors }) => {
  allowErrors(/status of 400/)
  const a = await device(null)
  await a.goto("/")
  await a.getByLabel("Email").fill("a@example.com")
  await a.getByRole("button", { name: "Send sign-in link" }).click()
  const link = (await a.getByRole("link", { name: "Open sign-in link" }).getAttribute("href"))!
  await a.goto(link)
  await expect(a.locator(".account-email")).toBeVisible()

  const b = await device(null)
  await b.goto(link)
  await expect(b.getByRole("status")).toContainText("expired or was already used")
  await expect(b.getByRole("heading", { name: "Sign in" })).toBeVisible()
})

test("the server refuses a bad email", async ({ device, allowErrors }) => {
  allowErrors(/status of 400/)
  const a = await device(null)
  await a.goto("/")
  // Passes the browser's own check, fails the server's.
  await a.getByLabel("Email").fill("a@b")
  await a.getByRole("button", { name: "Send sign-in link" }).click()
  await expect(a.locator(".form-error")).toHaveText("That doesn't look like an email address.")
})

test("each writer only sees their own posts", async ({ device, server }) => {
  const alice = await device("alice@example.com")
  await openList(alice)
  await alice.getByRole("button", { name: "+ New post" }).click()
  await alice.locator(".title-input").fill("Alice's secret draft")
  const aliceApi = apiAs(server, alice)
  await expect.poll(async () => (await aliceApi<Array<{ title: string }>>("/posts")).body.map((p) => p.title)).toContain("Alice's secret draft")
  const postId = new URL(alice.url()).searchParams.get("post")!

  const bob = await device("bob@example.com")
  await openList(bob)
  await expect(bob.locator(".post-title")).toHaveText(["Welcome to PocketPress"])
  // Even with the link, Bob gets nothing.
  expect((await apiAs(server, bob)(`/posts/${postId}`)).status).toBe(404)
})

test("two phones on one account share posts", async ({ device }) => {
  const a = await device()
  await openList(a)
  await a.getByRole("button", { name: "+ New post" }).click()
  await a.locator(".title-input").fill("Written on phone A")
  await a.getByRole("button", { name: "‹ Posts" }).click()

  const b = await device()
  await openList(b)
  await expect(b.locator(".post-title", { hasText: "Written on phone A" })).toBeVisible()
})

test("signing out removes drafts from the phone; signing back in brings them back", async ({ device }) => {
  const a = await device()
  await openList(a)
  await openPost(a, "Welcome")
  await a.getByRole("button", { name: "‹ Posts" }).click()
  const keys = () =>
    a.evaluate(async () => [
      ...Object.keys(localStorage).filter((k) => k.startsWith("pp.writer@example.com.")),
      ...(await indexedDB.databases()).map((d) => d.name).filter((n) => n === "pocketpress:writer@example.com"),
    ])
  expect((await keys()).sort()).toEqual(["pocketpress:writer@example.com", "pp.writer@example.com.admin", "pp.writer@example.com.imageBase", "pp.writer@example.com.owner", "pp.writer@example.com.syncedAt"]) // admin/owner flags, where pictures are served from and the last-sync time (shared by tabs) are remembered per user, and removed on sign out

  await a.getByRole("button", { name: "Sign out" }).click()
  await confirmSheet(a, "Sign out")
  await expect(a.getByRole("heading", { name: "Sign in" })).toBeVisible()
  await expect.poll(keys).toEqual([])
  await a.goto("/")
  await expect(a.getByRole("heading", { name: "Sign in" })).toBeVisible()

  await signIn(a, "writer@example.com")
  await expect(a.locator(".post-title")).toHaveText(["Welcome to PocketPress"])
})

test("a signed-in phone opens offline", async ({ device }) => {
  const a = await device()
  await openList(a)
  await openPost(a, "Welcome")
  await a.getByRole("button", { name: "‹ Posts" }).click()
  await a.route("**/api/**", (r) => r.abort())
  await a.reload()
  await expect(a.locator(".account-email")).toHaveText("Signed in as writer@example.com")
  await expect(a.locator(".post-title")).toHaveText(["Welcome to PocketPress"])
})

test("dev tools: one-tap test sign-in with sample posts, only when the server allows it", async ({ device }) => {
  const a = await device(null)
  await a.goto("/")
  await expect(a.locator(".sign-in")).toBeVisible()
  await expect(a.getByRole("button", { name: "Test sign-in with sample posts" })).toHaveCount(0)

  const dev = await TestServer.start({ DEV_TOOLS: "1" })
  try {
    await a.goto(dev.url)
    await a.getByRole("button", { name: "Test sign-in with sample posts" }).click()
    await expect(a.locator(".account-email")).toHaveText("Signed in as dev@pocketpress.test")
    await expect(a.locator(".post-open", { hasText: "Notes from the 7:42" })).toBeVisible()
    await a.getByRole("button", { name: "Add sample posts" }).click()
    await expect(a.getByText("You already have every sample post.")).toBeVisible()
  } finally {
    await dev.stop()
  }
})
