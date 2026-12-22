import { readFile } from "node:fs/promises"
import { apiAs, backToList, expect, openList, openPost, test, typeAtEnd, type Device } from "./fixtures.ts"

interface Summary { postId: string; title: string; tags: Array<string>; version: number }
interface Draft extends Summary { blocks: Array<{ type: string; variants: Array<{ source: string; content: Array<{ text: string; marks?: Array<{ type: string; href?: string }> }> }> }> }

const openImport = async (page: Device) => {
  await page.goto("/?view=account")
  await page.getByRole("button", { name: "Import posts…" }).click()
}
const panel = (page: Device) => page.getByRole("region", { name: "Import" })
const choose = (page: Device, files: ReadonlyArray<{ name: string; text: string | Buffer }>) =>
  page.locator("input[type=file]").setInputFiles(files.map((f) => ({ name: f.name, mimeType: "application/octet-stream", buffer: Buffer.from(f.text) })))
const titles = (list: Array<Summary>) => list.map((p) => p.title).sort()

test("Markdown files become drafts that reach the writer's other phone, and the screen says what to check", async ({ device, server }) => {
  const a = await device()
  await openList(a)
  await openImport(a)
  await choose(a, [
    { name: "tea.md", text: "---\ntitle: On tea\ntags: [Tea]\nslug: on-tea\n---\nHot **water** and [leaves](https://tea.example).\n\n| a | b |\n|---|---|\n| 1 | 2 |" },
    { name: "2020-01-02-plain.md", text: "Just words." },
    { name: "photo.jpg", text: "not text" }
  ])
  await expect(panel(a)).toContainText("2 posts imported as drafts.")
  await expect(panel(a)).toContainText("photo.jpg: It isn't a Markdown file (.md) or a zip.")
  await expect(panel(a).locator("li")).toHaveText([/^photo\.jpg/, "On tea: Kept as plain text: tables. Left out from the top of the file: slug."])
  await expect(panel(a)).toContainText("All saved to the server.")
  await expect(a.locator(".stat", { hasText: "published" }).locator(".stat-value")).toHaveText("0")
  await expect(a.locator(".stat", { hasText: "posts" }).locator(".stat-value")).toHaveText("3")

  const b = await device()
  await openList(b)
  await openPost(b, "On tea")
  await expect(b.locator(".pp-content").first()).toHaveText("Hot water and leaves.")
  await expect(b.locator(".pp-content strong").first()).toHaveText("water")
  const api = apiAs(server, a)
  const tea = (await api<Array<Summary>>("/posts")).body.find((p) => p.title === "On tea")!
  expect(tea.tags).toEqual(["tea"])
  const draft = (await api<Draft>(`/posts/${tea.postId}`)).body
  expect(draft.blocks.flatMap((x) => x.variants.map((v) => v.source))).toEqual(["human", "human"])
})

test("the app's own export comes back: a deleted post returns, and one that's still here is left alone", async ({ device, server }) => {
  const a = await device()
  const api = apiAs(server, a)
  await openList(a)
  await openImport(a)
  await choose(a, [{ name: "lost.md", text: "# Lost and found\n\n> Keep *this*.\n\n1. one\n2. two" }])
  await expect(panel(a)).toContainText("All saved to the server.")
  const download = a.waitForEvent("download")
  await a.getByRole("button", { name: "Export everything (.zip)" }).click()
  const zip = await readFile((await (await download).path())!)

  const before = (await api<Array<Summary>>("/posts")).body
  const lost = before.find((p) => p.title === "Lost and found")!
  const welcome = before.find((p) => p.title === "Welcome to PocketPress")!
  await openList(a)
  await openPost(a, "Lost and found")
  await api(`/posts/${lost.postId}`, { method: "DELETE" })
  await expect.poll(async () => {
    await openList(a)
    return a.locator(".post-title").allTextContents()
  }).toEqual(["Welcome to PocketPress"])

  await openImport(a)
  await choose(a, [{ name: "export.zip", text: zip }])
  await expect(panel(a)).toContainText("1 post imported as a draft. 1 post skipped: already here, and left as it is.")
  await expect(panel(a)).toContainText("All saved to the server.")
  const after = (await api<Array<Summary>>("/posts")).body
  expect(titles(after)).toEqual(["Lost and found", "Welcome to PocketPress"])
  expect(after.find((p) => p.postId === welcome.postId)!.version).toBe(welcome.version)
  expect(after.some((p) => p.postId === lost.postId)).toBe(false)
})

test("importing works offline and syncs later", async ({ device, server }) => {
  const a = await device()
  await openList(a)
  await a.goto("/?view=account")
  await a.evaluate(() => navigator.serviceWorker.ready)
  await a.context().setOffline(true)
  await a.getByRole("button", { name: "Import posts…" }).click()
  await choose(a, [{ name: "a.md", text: "# Written on a plane\n\nWords." }])
  await expect(panel(a)).toContainText("1 post imported as a draft.")
  await expect(panel(a)).toContainText("0 of 1 saved to the server.")
  await a.context().setOffline(false)
  await expect(panel(a)).toContainText("All saved to the server.", { timeout: 20_000 })
  expect(titles((await apiAs(server, a)<Array<Summary>>("/posts")).body)).toEqual(["Welcome to PocketPress", "Written on a plane"])
})

test("markup in an imported file never runs, and opening the post changes nothing", async ({ device, server }) => {
  const a = await device()
  await openList(a)
  await openImport(a)
  const hostile = "<img src=x onerror=\"window.pwned=1\">\n\n<script>window.pwned=1</script>\n\n[tap](javascript:window.pwned=1) **`bold code`** [`linked`](https://a.example)\n\n- a\n- b\n\n---\n\n![](https://127.0.0.1:1/x.png)"
  await choose(a, [{ name: "<img src=x onerror=window.pwned=1>.md", text: hostile }])
  await expect(panel(a)).toContainText("All saved to the server.")
  await openList(a)
  await openPost(a, "onerror")
  await expect(a.locator(".pp-content").first()).toHaveText("<img src=x onerror=\"window.pwned=1\">")
  await expect(a.locator(".pp-content").nth(2)).toHaveText("[tap](javascript:window.pwned=1) bold code linked")
  expect(await a.locator(".pp-content a").evaluateAll((els) => els.map((e) => e.getAttribute("href")))).toEqual(["https://a.example"])
  await backToList(a)
  await openList(a)
  expect(await a.evaluate(() => (window as unknown as { pwned?: number }).pwned)).toBeUndefined()
  const post = (await apiAs(server, a)<Array<Summary>>("/posts")).body.find((p) => p.title.includes("onerror"))!
  expect(post.version).toBe(1)
})

test("while a big import uploads, what the writer types still reaches the server", async ({ device, server }) => {
  const a = await device()
  const api = apiAs(server, a)
  await openList(a)
  await openImport(a)
  await choose(a, Array.from({ length: 150 }, (_, i) => ({ name: `post-${i}.md`, text: `# Post ${i}\n\nWords ${i}.` })))
  await expect(panel(a)).toContainText("150 posts imported as drafts.")
  await a.getByRole("button", { name: "‹ Posts" }).click()
  await a.locator(".post-open", { hasText: "Welcome" }).click()
  await a.locator(".pp-block").first().waitFor()
  const id = (await a.locator(".pp-block").first().getAttribute("data-block-id"))!
  await typeAtEnd(a, id, " Meanwhile.")
  const welcome = async () => {
    const list = (await api<Array<Summary>>("/posts")).body
    const text = JSON.stringify((await api<Draft>(`/posts/${list.find((p) => p.title === "Welcome to PocketPress")!.postId}`)).body.blocks)
    return { typed: text.includes("Meanwhile."), arrived: list.length }
  }
  await expect.poll(async () => (await welcome()).typed).toBe(true)
  expect((await welcome()).arrived).toBeLessThan(151) // it didn't wait for all of them
  await expect.poll(async () => (await welcome()).arrived, { timeout: 40_000 }).toBe(151)
})
