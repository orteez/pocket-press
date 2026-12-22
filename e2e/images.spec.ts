// The app can't show or edit images yet; a post that has one must keep it anyway.
import { apiAs, block, expect, openList, openPost, test, typeAtEnd } from "./fixtures.ts"

interface Draft { blocks: Array<Record<string, unknown> & { id: string }> }

const t = "2026-01-01T00:00:00.000Z"
const make = (id: string, type: string, text: string, attrs?: Record<string, unknown>) =>
  ({ id, type, ...(attrs ? { attrs } : {}), variants: [{ id: `${id}_v`, content: [{ text }], source: "human", createdAt: t }], activeId: `${id}_v`, rev: 0 })
const image = make("b_img", "image", "My cat", { src: "https://example.invalid/cat.jpg", alt: "A cat", width: 800, height: 600 })

test("a post with an image keeps it while the text around it is edited", async ({ device, server }) => {
  const a = await device()
  const api = apiAs(server, a)
  await openList(a)
  const create = async (postId: string, title: string, blocks: Array<ReturnType<typeof make>>) =>
    expect((await api(`/posts/${postId}/sync`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ title, order: blocks.map((b) => b.id), ops: blocks.map((b) => ({ opId: `op_${postId}_${b.id}`, blockId: b.id, baseRev: 0, block: b })) })
    })).status).toBe(200)
  await create("p_mixed", "Pictures", [make("b_top", "paragraph", "Above"), image, make("b_end", "paragraph", "Below")])
  await create("p_only", "", [image])
  const serverBlocks = async (postId: string) => (await api<Draft>(`/posts/${postId}`)).body.blocks
  const stored = (await serverBlocks("p_mixed"))[1]

  await openList(a)
  await openPost(a, "Pictures")
  await expect(a.locator(".pp-kept")).toContainText("My cat")
  await typeAtEnd(a, "b_top", " the picture")
  await typeAtEnd(a, "b_end", " it")
  await expect.poll(async () => (await serverBlocks("p_mixed")).map((b) => b.id === "b_img" ? "image" : JSON.stringify(b).includes("Below it")))
    .toEqual([false, "image", true])
  expect((await serverBlocks("p_mixed"))[1]).toEqual(stored)

  // One Backspace at the start of the next paragraph only selects the image.
  await block(a, "b_end").locator(".pp-content").click()
  await a.keyboard.press("Home")
  await a.keyboard.press("Backspace")
  await expect(a.locator(".pp-kept")).toHaveClass(/ProseMirror-selectednode/)

  // Typing with it selected writes below it.
  await a.keyboard.type("Between")
  await expect.poll(async () => (await serverBlocks("p_mixed")).map((b) => b.type)).toEqual(["paragraph", "image", "paragraph", "paragraph"])

  // A post that is nothing but an image isn't thrown away as an empty one.
  await openList(a)
  await a.locator(".post-open").filter({ hasText: "Untitled" }).click()
  await expect(a.locator(".pp-kept")).toBeVisible()
  await a.getByRole("button", { name: "‹ Posts" }).click()
  await expect(a.locator(".post-open").filter({ hasText: "Untitled" })).toBeVisible()
  expect(await serverBlocks("p_only")).toHaveLength(1)
})
