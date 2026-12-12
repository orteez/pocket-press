import { apiAs, block, DEFAULT_EMAIL, expect, openList, openPost, sessionCookie, signIn, test, typeAtEnd } from "./fixtures.ts"

interface Draft { blocks: Array<{ id: string; rev: number; conflict?: boolean; variants: Array<{ content: Array<{ text: string }> }> }> }

const textOf = (b: Draft["blocks"][number]) => b.variants.map((v) => v.content.map((r) => r.text).join(""))

test("test mode shows the no-database banner", async ({ device }) => {
  const a = await device()
  await openList(a)
  await expect(a.locator(".banner")).toContainText("Test mode, no database")
})

test("an edit on one phone reaches another", async ({ device, server }) => {
  const a = await device()
  const api = apiAs(server, a)
  await openList(a)
  await openPost(a, "Welcome")
  await typeAtEnd(a, "b_quote", " (A)")
  const postId = new URL(a.url()).searchParams.get("post")!
  await expect.poll(async () => textOf((await api<Draft>(`/posts/${postId}`)).body.blocks.find((b) => b.id === "b_quote")!)[0])
    .toMatch(/\(A\)$/)

  const b = await device()
  await b.goto(`/?post=${postId}`)
  await expect(block(b, "b_quote")).toContainText("(A)")
})

test("offline edits to the same block keep both versions", async ({ device, server }) => {
  const a = await device()
  const api = apiAs(server, a)
  await openList(a)
  await openPost(a, "Welcome")
  const postId = new URL(a.url()).searchParams.get("post")!
  const quote = async () => (await api<Draft>(`/posts/${postId}`)).body.blocks.find((b) => b.id === "b_quote")!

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
  const others = (await api<Draft>(`/posts/${postId}`)).body.blocks.filter((x) => x.id !== "b_quote" && x.id !== "b_conflict")
  expect(others.every((x) => !x.conflict)).toBe(true)
})

test("after a server restart the phone signs in again and uploads its copy", async ({ device, server }) => {
  const a = await device()
  const api = apiAs(server, a)
  await openList(a)
  await openPost(a, "Welcome")
  const postId = new URL(a.url()).searchParams.get("post")!
  const count = (await api<Draft>(`/posts/${postId}`)).body.blocks.length

  // Test mode keeps accounts in memory too: a restart signs everyone out and wipes posts.
  await server.restart()
  await a.reload()
  await expect(a.getByRole("button", { name: "Send sign-in link" })).toBeVisible()

  await signIn(a, DEFAULT_EMAIL)
  // The device copy survived; it is back on the server once opened.
  await expect(a.locator(".post-title")).toHaveText(["Welcome to PocketPress"])
  await expect(a.locator(".post-meta")).toContainText("on this device only")
  await openPost(a, "Welcome")
  const cookie = await sessionCookie(a)
  await expect.poll(async () => (await api<Draft>(`/posts/${postId}`)).body?.blocks?.length).toBe(count)
  // No second demo post was seeded next to it.
  const list = await api<Array<{ title: string }>>("/posts")
  expect(list.body.map((p) => p.title)).toEqual(["Welcome to PocketPress"])
})

test("a session that ends mid-edit asks to sign in and keeps the drafts", async ({ device, server }) => {
  const a = await device()
  await openList(a)
  await openPost(a, "Welcome")
  await server.restart()
  await typeAtEnd(a, "b_quote", " (offline thought)")
  await expect(a.getByText("You've been signed out")).toBeVisible({ timeout: 10_000 })
  await signIn(a, DEFAULT_EMAIL)
  await openPost(a, "Welcome")
  await expect(block(a, "b_quote")).toContainText("(offline thought)")
})
