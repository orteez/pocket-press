import { crc32, deflateSync } from "node:zlib"
import { apiAs, block, expect, openList, openPost, test, typeAtEnd, type Device } from "./fixtures.ts"
import type { TestServer } from "./server.ts"

/** A plain PNG, the size of a small camera photo, made here so no binary lives in the repo. */
const png = (width: number, height: number) => {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), body.length + 4)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  const row = Buffer.alloc(1 + width * 3, 0x80)
  row[0] = 0
  const pixels = Buffer.concat(Array.from({ length: height }, () => row))
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))])
}

const PHOTO = { name: "photo.png", mimeType: "image/png", buffer: png(2400, 1600) }
const UPLOADS = "**/api/image-files/**"

interface Draft { blocks: Array<{ type: string; attrs?: { imageId?: string; width?: number; height?: number; alt?: string }; variants: Array<{ content: Array<{ text: string }> }> }> }

/** A new post called `title` with a line of text, on a phone with a blog. */
const newPost = async (page: Device, server: TestServer, title: string) => {
  const api = apiAs(server, page)
  await openList(page)
  await api("/blog", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ handle: "amy", title: "Amy", description: "", themeId: "paper" }) })
  await page.getByRole("button", { name: "New post" }).click()
  await page.getByLabel("Post title").fill(title)
  await page.locator(".pp-content").first().click()
  await page.keyboard.type("Look at this.")
  const postId = new URL(page.url()).searchParams.get("post")!
  return { api, postId, draft: async () => (await api<Draft>(`/posts/${postId}`)).body }
}

const addPicture = async (page: Device) => {
  await page.getByRole("button", { name: "Change block type" }).click()
  const chooser = page.waitForEvent("filechooser")
  await page.getByRole("menuitem", { name: "Picture" }).click()
  await (await chooser).setFiles(PHOTO)
  await expect(page.locator(".pp-image img")).toBeVisible()
}

const imageOf = (draft: Draft | undefined) => draft?.blocks?.find((b) => b.type === "image")

/** Both sizes are on the server. */
const stored = async (server: TestServer, imageId: string | undefined) =>
  imageId ? [(await fetch(`${server.url}/i/${imageId}`)).status, (await fetch(`${server.url}/i/${imageId}-s`)).status] : []

test("a picture with a caption and description reaches another phone and the blog", async ({ device, server }) => {
  const a = await device()
  const { draft, postId } = await newPost(a, server, "Harbour")
  await addPicture(a)
  await a.getByRole("button", { name: "Add a caption and description" }).click()
  await a.getByLabel("Description, for people").fill("Boats at dawn")
  await a.getByLabel("Caption", { exact: true }).fill("The harbour")
  await a.getByRole("button", { name: "New caption version" }).click()
  await a.getByLabel("Caption", { exact: true }).fill("Morning at the harbour")
  await a.keyboard.press("Escape")

  await expect.poll(async () => imageOf(await draft())?.attrs?.alt).toBe("Boats at dawn")
  await expect.poll(async () => imageOf(await draft())?.variants.map((v) => v.content[0]?.text)).toEqual(["The harbour", "Morning at the harbour"])
  const attrs = imageOf(await draft())!.attrs!
  expect([attrs.width, attrs.height]).toEqual([2000, 1333])
  await expect.poll(() => stored(server, attrs.imageId)).toEqual([200, 200])

  const b = await device()
  await b.goto(`/?post=${postId}`)
  await expect(b.locator(".pp-image img")).toBeVisible()
  expect(await b.locator(".pp-image img").evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(1000)

  await a.getByRole("button", { name: "Publish" }).click()
  await a.locator(".sheet-root.is-open").getByRole("button", { name: "Publish", exact: true }).click()
  const link = a.locator(".publish-link")
  await expect(link).toBeVisible()
  const reader = await device(null)
  await reader.goto((await link.getAttribute("href"))!)
  const img = reader.locator("figure img")
  await expect(img).toHaveAttribute("alt", "Boats at dawn")
  await expect(img).toHaveAttribute("width", "2000")
  await expect(img).toHaveAttribute("height", "1333")
  await expect(reader.locator("figcaption")).toHaveText("Morning at the harbour")
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true)
})

test("a picture added offline shows at once and uploads when the phone is back", async ({ device, server }) => {
  const a = await device()
  const { draft } = await newPost(a, server, "On the train")
  // The app must be kept for offline use before it can load anything new without a connection.
  await a.evaluate(() => navigator.serviceWorker.ready)
  await a.context().setOffline(true)
  await addPicture(a)
  await expect(a.locator(".banner")).toContainText("Can't reach the server")
  await a.locator(".pp-content").last().click()
  await a.keyboard.type("Still writing.")

  await a.context().setOffline(false)
  await expect.poll(async () => (await draft())?.blocks?.map((x) => x.type)).toEqual(["paragraph", "image", "paragraph"])
  await expect.poll(async () => stored(server, imageOf(await draft())?.attrs?.imageId), { timeout: 15_000 }).toEqual([200, 200])
})

test("an app killed in the middle of an upload finishes it next time", async ({ device, server }) => {
  const a = await device()
  const { draft, postId } = await newPost(a, server, "Interrupted")
  let started = 0
  await a.route(UPLOADS, () => void started++) // the upload hangs, never answered
  await addPicture(a)
  await expect.poll(() => started).toBe(1)
  await expect.poll(async () => imageOf(await draft())?.attrs?.imageId).toBeTruthy()
  const imageId = imageOf(await draft())!.attrs!.imageId
  expect(await stored(server, imageId)).toEqual([404, 404])
  await a.close()

  const again = await a.context().newPage()
  await again.goto(`/?post=${postId}`)
  await expect(again.locator(".pp-image img")).toBeVisible()
  await expect.poll(() => stored(server, imageId), { timeout: 15_000 }).toEqual([200, 200])
})

test("publishing waits for a picture that is still uploading", async ({ device, server, allowErrors }) => {
  const a = await device()
  await newPost(a, server, "Not yet")
  const held: Array<() => Promise<void>> = []
  let open = false
  await a.route(UPLOADS, (route) => (open ? route.continue() : void held.push(() => route.continue())))
  await addPicture(a)
  await expect.poll(() => held.length).toBe(1)

  await a.getByRole("button", { name: "Publish" }).click()
  const sheet = a.locator(".sheet-root.is-open")
  await expect(sheet).toContainText("1 image is still uploading.")
  await expect(sheet.getByRole("button", { name: "Publish", exact: true })).toHaveCount(0)

  open = true
  for (const release of held) await release()
  await sheet.getByRole("button", { name: "Publish", exact: true }).click()
  await expect(a.locator(".publish-link")).toBeVisible()
})

interface Kept { blocks: Array<Record<string, unknown> & { id: string }> }

/** A block as another app would sync it: an image with an outside address, not an upload. */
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
  const serverBlocks = async (postId: string) => (await api<Kept>(`/posts/${postId}`)).body.blocks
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
