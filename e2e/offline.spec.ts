import { apiAs, backToList, block, expect, openList, openPost, test, typeAtEnd } from "./fixtures.ts"
import { connectMcp } from "./mcp.ts"

interface Draft { blocks: Array<{ id: string; activeId: string; variants: Array<{ id: string; content: Array<{ text: string }> }> }> }

const activeText = (d: Draft, id: string) => {
  const b = d.blocks.find((x) => x.id === id)!
  return b.variants.find((v) => v.id === b.activeId)!.content.map((r) => r.text).join("")
}

/** Stands in for the app's 15-second background timer, so tests don't sit and wait for it. */
const nudge = (page: import("@playwright/test").Page) => page.evaluate(() => dispatchEvent(new Event("online")))

test("a post never opened on this phone can be read offline", async ({ device, server }) => {
  const b = await device()
  const api = apiAs(server, b)
  await openList(b)
  await b.getByRole("button", { name: "+ New post" }).click()
  await b.locator(".title-input").fill("Written elsewhere")
  await b.locator(".title-input").press("Enter")
  await b.keyboard.type("Read on the train.")
  await expect.poll(async () => (await api<Array<{ excerpt: string }>>("/posts")).body.some((p) => p.excerpt === "Read on the train.")).toBe(true)

  const a = await device()
  await openList(a)
  await expect(a.locator(".post-title", { hasText: "Written elsewhere" })).toBeVisible()
  await expect(a.locator(".post-meta").first()).not.toContainText("syncing")

  await a.route("**/api/**", (r) => r.abort())
  await a.reload()
  // Not openPost: that waits for the phone to be online.
  await a.locator(".post-open", { hasText: "Written elsewhere" }).click()
  await expect(a.locator(".ProseMirror")).toContainText("Read on the train.")
})

test("an open post takes in another phone's edit without losing the writer's place", async ({ device, server }) => {
  const a = await device()
  const api = apiAs(server, a)
  await openList(a)
  await openPost(a, "Welcome")
  const postId = new URL(a.url()).searchParams.get("post")!
  // A's cursor sits at the end of the intro.
  await typeAtEnd(a, "b_intro", " A1")

  const b = await device()
  await b.goto(`/?post=${postId}`)
  await typeAtEnd(b, "b_quote", " (from B)")
  await expect.poll(async () => activeText((await api<Draft>(`/posts/${postId}`)).body, "b_quote")).toMatch(/\(from B\)$/)

  await nudge(a)
  await expect(block(a, "b_quote")).toContainText("(from B)")
  // Still typing where A left off.
  await a.keyboard.type(" A2")
  await expect(block(a, "b_intro").locator(".pp-content")).toContainText("A1 A2")
  await expect.poll(async () => {
    const d = (await api<Draft>(`/posts/${postId}`)).body
    return [activeText(d, "b_intro").endsWith("A1 A2"), activeText(d, "b_quote").endsWith("(from B)")]
  }).toEqual([true, true])
})

test("an assistant's edit shows up in the open post", async ({ device, server }) => {
  const a = await device()
  await openList(a)
  await a.getByRole("button", { name: "Assistants" }).click()
  await a.getByLabel("Name").fill("Claude")
  await a.getByRole("button", { name: "Create access token" }).click()
  const token = (await a.getByTestId("new-token").innerText()).trim()
  await a.goto("/")
  await openPost(a, "Welcome")
  const postId = new URL(a.url()).searchParams.get("post")!
  await expect(block(a, "b_quote")).toHaveAttribute("data-count", "1")

  const mcp = await connectMcp(server.url, token)
  const added = await mcp.tool!("add_version", { postId, blockId: "b_quote", text: "Kettle first.", mode: "tighten" })
  expect(added.isError).toBe(false)

  await nudge(a)
  await expect(block(a, "b_quote")).toHaveAttribute("data-count", "2")
  // The writer's words stay chosen.
  await expect(block(a, "b_quote").locator(".pp-content")).toHaveText("Nothing is so urgent that it can't wait for the kettle.")
})

test("offline edits go up on reconnect without opening the post again", async ({ device, server }) => {
  const a = await device()
  const api = apiAs(server, a)
  await openList(a)
  await openPost(a, "Welcome")
  const postId = new URL(a.url()).searchParams.get("post")!

  await a.context().setOffline(true)
  await typeAtEnd(a, "b_quote", " (offline)")
  await backToList(a)
  await expect(a.locator(".post-meta").first()).toContainText("on this device only")
  expect(activeText((await api<Draft>(`/posts/${postId}`)).body, "b_quote")).not.toMatch(/offline/)

  await a.context().setOffline(false)
  await expect.poll(async () => activeText((await api<Draft>(`/posts/${postId}`)).body, "b_quote")).toMatch(/\(offline\)$/)
  await expect(a.locator(".post-meta").first()).not.toContainText(/syncing|on this device/)
})

test("edits made offline survive closing the app", async ({ device, server }) => {
  const a = await device()
  const api = apiAs(server, a)
  await openList(a)
  await openPost(a, "Welcome")
  const postId = new URL(a.url()).searchParams.get("post")!

  await a.route("**/api/**", (r) => r.abort())
  await typeAtEnd(a, "b_quote", " (kept)")
  // Swiping the app away first sends it to the background, which saves at once rather than
  // after the usual pause.
  await a.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true })
    document.dispatchEvent(new Event("visibilitychange"))
  })
  await a.waitForTimeout(150)
  const context = a.context()
  await a.close()

  const again = await context.newPage()
  await again.goto(`/?post=${postId}`)
  await expect(block(again, "b_quote")).toContainText("(kept)")
  await expect.poll(async () => activeText((await api<Draft>(`/posts/${postId}`)).body, "b_quote")).toMatch(/\(kept\)$/)
})
