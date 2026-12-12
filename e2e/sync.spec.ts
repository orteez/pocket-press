import { block, expect, openList, openPost, test, typeAtEnd } from "./fixtures.ts"

interface Draft { blocks: Array<{ id: string; rev: number; conflict?: boolean; variants: Array<{ content: Array<{ text: string }> }> }> }

const textOf = (b: Draft["blocks"][number]) => b.variants.map((v) => v.content.map((r) => r.text).join(""))

test("test mode shows the no-database banner", async ({ device }) => {
  const a = await device()
  await openList(a)
  await expect(a.locator(".banner")).toContainText("Test mode, no database")
})

test("an edit on one phone reaches another", async ({ device, server }) => {
  const a = await device()
  await openList(a)
  await openPost(a, "Welcome")
  await typeAtEnd(a, "b_quote", " (A)")
  const postId = new URL(a.url()).searchParams.get("post")!
  await expect.poll(async () => textOf((await server.api<Draft>(`/posts/${postId}`)).body.blocks.find((b) => b.id === "b_quote")!)[0])
    .toMatch(/\(A\)$/)

  const b = await device()
  await b.goto(`/?post=${postId}`)
  await expect(block(b, "b_quote")).toContainText("(A)")
})

test("offline edits to the same block keep both versions", async ({ device, server }) => {
  const a = await device()
  await openList(a)
  await openPost(a, "Welcome")
  const postId = new URL(a.url()).searchParams.get("post")!
  const quote = async () => (await server.api<Draft>(`/posts/${postId}`)).body.blocks.find((b) => b.id === "b_quote")!

  const b = await device()
  await b.goto(`/?post=${postId}`)
  await expect(b.locator(".topbar .sync-dot")).toHaveClass(/is-online/)

  await b.context().setOffline(true)
  await typeAtEnd(b, "b_quote", " then B")
  await typeAtEnd(a, "b_quote", " then A")
  await expect.poll(async () => textOf(await quote())[0]).toMatch(/then A$/)
  await expect(b.locator(".banner")).toContainText("Can't reach the server")

  await b.context().setOffline(false)
  await expect.poll(async () => (await quote()).conflict, { timeout: 15_000 }).toBe(true)
  const texts = textOf(await quote())
  expect(texts).toHaveLength(2)
  expect(texts.some((t) => t.endsWith("then A"))).toBe(true)
  expect(texts.some((t) => t.endsWith("then B"))).toBe(true)
  await expect(block(b, "b_quote")).toHaveClass(/pp-conflict/)

  // Nothing else was touched.
  const others = (await server.api<Draft>(`/posts/${postId}`)).body.blocks.filter((x) => x.id !== "b_quote" && x.id !== "b_conflict")
  expect(others.every((x) => !x.conflict)).toBe(true)
})

test("after a server restart the phone uploads its copy again", async ({ device, server }) => {
  const a = await device()
  await openList(a)
  await openPost(a, "Welcome")
  const postId = new URL(a.url()).searchParams.get("post")!
  const count = (await server.api<Draft>(`/posts/${postId}`)).body.blocks.length

  await server.restart()
  expect((await server.api(`/posts/${postId}`)).status).toBe(404)

  await a.reload()
  await expect.poll(async () => (await server.api<Draft>(`/posts/${postId}`)).body?.blocks?.length).toBe(count)
  const list = await server.api<Array<{ title: string }>>("/posts")
  expect(list.body.map((p) => p.title)).toEqual(["Welcome to PocketPress"])
})
