import { apiAs, block, expect, openList, openPost, test, typeAtEnd } from "./fixtures.ts"
import { TestServer } from "./server.ts"

/** Editor's read on phones, against the fake AI: no key, no network, no cost. */
const withAi = test.extend<{ server: TestServer }>({
  server: async ({}, use, info) => {
    const server = await TestServer.start({ AI_FAKE: "1", AI_NEW_ACCOUNT_READS_PER_MONTH: "20", AI_READS_PER_MONTH: "20" })
    await use(server)
    await server.stop()
    if (info.status !== info.expectedStatus) await info.attach("server.log", { body: server.log })
  }
})

type Page = import("@playwright/test").Page
const readButton = (page: Page) => page.getByRole("button", { name: "Editor's read" })
const sheet = (page: Page) => page.getByRole("dialog", { name: "Editor's read" })
const openRead = async (page: Page) => {
  await readButton(page).click()
  await expect(sheet(page)).toBeVisible()
}
const calls = (server: TestServer) => server.log.split("\n").filter((l) => l.includes('"ai call"')).map((l) => (JSON.parse(l) as { outcome: string }).outcome)

test("without AI on the server the app shows nothing about it", async ({ device }) => {
  const a = await device()
  await openList(a)
  await openPost(a, "Welcome")
  await expect(a.locator(".word-count")).toBeVisible()
  await expect(readButton(a)).toHaveCount(0)
})

withAi("asks once, shows notes, and never changes the post", async ({ device, server }) => {
  const a = await device()
  await openList(a)
  await openPost(a, "Welcome")
  const api = apiAs(server, a)
  const [post] = (await api<Array<{ postId: string }>>("/posts")).body
  const draft = async () => (await api<{ version: number; blocks: unknown }>(`/posts/${post!.postId}`)).body
  const before = await draft()
  const shown = await a.locator(".pp-editor").innerText()

  await openRead(a)
  await sheet(a).getByRole("button", { name: "Read this post" }).click()
  await expect(sheet(a)).toContainText("sends this post's title and text to Anthropic")
  await expect(sheet(a)).toContainText("up to 30 days")
  await sheet(a).getByRole("button", { name: "Not now" }).click()
  expect(calls(server)).toEqual([])

  await sheet(a).getByRole("button", { name: "Read this post" }).click()
  await sheet(a).getByRole("button", { name: "Allow and read" }).click()
  const notes = sheet(a).locator(".read-note")
  await expect(notes).toHaveCount(2)
  await expect(notes.first()).toContainText("Question")
  await expect(sheet(a)).toContainText("19 reads left this month.")
  expect(calls(server)).toEqual(["ok"])
  expect(await a.locator(".pp-editor").innerText()).toBe(shown)
  expect(await draft()).toEqual(before)

  // Permission is remembered, and so are the notes: nothing is asked or sent again.
  await a.keyboard.press("Escape")
  await a.reload()
  await a.locator(".pp-block").first().waitFor()
  await openRead(a)
  await expect(notes).toHaveCount(2)
  expect(calls(server)).toEqual(["ok"])
  await notes.first().getByRole("button", { name: /Dismiss/ }).click()
  await expect(notes).toHaveCount(1)
  await sheet(a).getByRole("button", { name: "Read again" }).click()
  await expect(notes).toHaveCount(2)
})

withAi("a note goes once the words it quotes are gone", async ({ device }) => {
  const a = await device()
  await openList(a)
  await openPost(a, "Welcome")
  await openRead(a)
  await sheet(a).getByRole("button", { name: "Read this post" }).click()
  await sheet(a).getByRole("button", { name: "Allow and read" }).click()
  const notes = sheet(a).locator(".read-note")
  await expect(notes).toHaveCount(2)
  const quote = (await notes.first().locator(".read-note-quote").innerText()).slice(1, -1)

  // Tapping a note goes to its block.
  await notes.first().locator(".read-note-body").click()
  await expect(sheet(a)).toBeHidden()
  const target = a.locator(".pp-block", { hasText: quote }).first()
  await expect(target).toBeInViewport()
  const id = (await target.getAttribute("data-block-id"))!
  await block(a, id).locator(".pp-content").click({ clickCount: 3 })
  await a.keyboard.type("Something else entirely.")

  await openRead(a)
  await expect(notes).toHaveCount(1)
  await expect(sheet(a)).not.toContainText(quote)
})

withAi("closing the sheet cancels the call, and writing carries on", async ({ device, server }) => {
  const a = await device()
  await openList(a)
  await openPost(a, "Welcome")
  await typeAtEnd(a, "b_quote", " [fake:slow]")
  await openRead(a)
  await sheet(a).getByRole("button", { name: "Read this post" }).click()
  const sent = a.waitForRequest("**/api/ai/read")
  await sheet(a).getByRole("button", { name: "Allow and read" }).click()
  await expect(sheet(a)).toContainText("Reading your post")
  await sent
  await a.keyboard.press("Escape")
  await expect.poll(() => calls(server)).toEqual(["cancelled"])
  await typeAtEnd(a, "b_quote", " Still writing.")
  await expect(block(a, "b_quote")).toContainText("Still writing.")
  await expect(a.locator(".topbar .sync-dot")).toHaveClass("sync-dot is-online")
})

withAi("when the AI is down the writer can try again", async ({ device, server, allowErrors }) => {
  allowErrors(/status of 502/)
  const a = await device()
  await openList(a)
  await openPost(a, "Welcome")
  await typeAtEnd(a, "b_quote", " [fake:down]")
  await openRead(a)
  await sheet(a).getByRole("button", { name: "Read this post" }).click()
  await sheet(a).getByRole("button", { name: "Allow and read" }).click()
  await expect(sheet(a).getByRole("alert")).toHaveText("The AI couldn't be reached. Try again.")
  await expect(sheet(a)).toContainText("20 reads left this month.")
  await sheet(a).getByRole("button", { name: "Try again" }).click()
  await expect.poll(() => calls(server)).toEqual(["unavailable 529", "unavailable 529"])
})

withAi("AI switched off in settings hides Editor's read", async ({ device }) => {
  const a = await device()
  await openList(a)
  await a.locator(".account-email").click()
  await a.getByRole("button", { name: /^Settings/ }).click()
  await a.getByRole("switch", { name: /AI help/ }).click()
  await expect(a.getByRole("switch", { name: /AI help/ })).not.toBeChecked()
  await openList(a)
  await openPost(a, "Welcome")
  await expect(a.locator(".word-count")).toBeVisible()
  await expect(readButton(a)).toHaveCount(0)
})
