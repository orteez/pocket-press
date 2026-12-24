import { block, expect, openList, openPost, swipe, test, confirmSheet } from "./fixtures.ts"
import { connectMcp } from "./mcp.ts"

const createToken = async (page: import("@playwright/test").Page, name: string) => {
  await page.getByRole("button", { name: "Assistants" }).click()
  await page.getByLabel("Name").fill(name)
  await page.getByRole("button", { name: "Create access token" }).click()
  return (await page.getByTestId("new-token").innerText()).trim()
}

test("an assistant's suggestions land next to the writer's text", async ({ device, server }) => {
  const a = await device()
  await openList(a)
  const token = await createToken(a, "Claude")
  expect(token).toMatch(/^ppat_/)
  await expect(a.locator(".assistants")).toContainText(`${server.url}/mcp`)

  const mcp = await connectMcp(server.url, token)
  const posts = ((await mcp.tool!("list_posts")).data as { posts: Array<{ postId: string; title: string }> }).posts
  const demo = posts.find((p) => p.title === "Welcome to PocketPress")!
  const added = await mcp.tool!("add_version", { postId: demo.postId, blockId: "b_quote", text: "Nothing can't wait for the kettle.", mode: "punchier" })
  expect(added.isError).toBe(false)
  await mcp.tool!("add_alternatives", { postId: demo.postId, blockId: "b_quote", phrase: "urgent", options: ["pressing"] })

  await a.getByRole("button", { name: "‹ Posts" }).click()
  await openPost(a, "Welcome")
  const quote = block(a, "b_quote")
  // The writer's words stay chosen.
  await expect(quote.locator(".pp-content")).toHaveText("Nothing is so urgent that it can't wait for the kettle.")
  await expect(quote).toHaveAttribute("data-count", "2")
  await expect(quote.locator(".pp-alt")).toHaveText("urgent")
  await swipe(a, "b_quote", -200)
  await expect(quote.locator(".pp-count")).toHaveAccessibleName(/, AI · punchier\./)
  await expect(quote.locator(".pp-content")).toHaveText("Nothing can't wait for the kettle.")
})

test("an assistant's draft shows up in the posts list", async ({ device, server }) => {
  const a = await device()
  await openList(a)
  const token = await createToken(a, "Claude")
  const mcp = await connectMcp(server.url, token)
  await mcp.tool!("create_draft", { title: "Drafted by Claude", blocks: [{ type: "paragraph", text: "A first paragraph to rework." }] })

  await a.getByRole("button", { name: "Done" }).click()
  await a.getByRole("button", { name: "‹ Posts" }).click()
  await expect(a.locator(".post-title", { hasText: "Drafted by Claude" })).toBeVisible()
  await openPost(a, "Drafted by Claude")
  await expect(a.locator(".pp-content").first()).toHaveText("A first paragraph to rework.")
})

test("revoking a token cuts the assistant off", async ({ device, server }) => {
  const a = await device()
  await openList(a)
  const token = await createToken(a, "Old laptop")
  expect((await connectMcp(server.url, token)).status).toBe(200)
  await a.getByRole("button", { name: "Done" }).click()
  await expect(a.locator(".token-name")).toHaveText(["Old laptop"])
  await a.getByRole("button", { name: "Revoke Old laptop" }).click()
  await confirmSheet(a, "Revoke")
  await expect(a.locator(".posts-empty")).toHaveText("No assistants connected.")
  expect((await connectMcp(server.url, token)).status).toBe(401)
})

test("tokens belong to one writer", async ({ device, server }) => {
  const alice = await device("alice@example.com")
  await openList(alice)
  const token = await createToken(alice, "Claude")
  const bob = await device("bob@example.com")
  await openList(bob)
  await bob.getByRole("button", { name: "Assistants" }).click()
  await expect(bob.locator(".posts-empty")).toHaveText("No assistants connected.")
  const titles = ((await (await connectMcp(server.url, token)).tool!("list_posts")).data as { posts: Array<{ title: string }> }).posts.map((p) => p.title)
  expect(titles).toEqual(["Welcome to PocketPress"])
})
