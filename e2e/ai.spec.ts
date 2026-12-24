import { apiAs, block, expect, openList, openPost, test, typeAtEnd } from "./fixtures.ts"
import { TestServer } from "./server.ts"

/** Editor's read, wording suggestions and fixes on phones, against the fake AI: no key, no network, no cost. */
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

/* Wording suggestions: Versions, then "Suggest wording". */
const versions = (page: Page) => page.getByRole("dialog", { name: "Versions" })
const wording = (page: Page) => page.getByRole("dialog", { name: "Suggest wording" })
const suggestions = (page: Page) => wording(page).locator("li")
const openWording = async (page: Page, id: string) => {
  await block(page, id).locator(".pp-content").click()
  await page.getByRole("button", { name: "Versions", exact: true }).click()
  await versions(page).getByRole("button", { name: "Suggest wording" }).click()
  await expect(wording(page)).toBeVisible()
}
const allow = (page: Page) => wording(page).getByRole("button", { name: "Allow and continue" }).click()
const send = (page: Page) => wording(page).getByRole("button", { name: "Suggest", exact: true }).click()
interface Version { id: string; source: string; mode?: string; stale?: boolean; content: Array<{ text: string; marks?: Array<{ type: string }> }> }
interface Stored { id: string; rev: number; activeId: string; variants: Array<Version> }
const words = (v: Version | undefined) => v?.content.map((r) => r.text).join("")
/** The block as the server has it. */
const stored = async (server: TestServer, page: Page, id: string) => {
  const postId = new URL(page.url()).searchParams.get("post")!
  return (await apiAs(server, page)<{ blocks: Array<Stored> }>(`/posts/${postId}`)).body.blocks.find((b) => b.id === id)!
}
const HELP = "Try it: swipe a block with a count after its text sideways to flip between versions, tap a dotted phrase to pick a word, select some text and tap Alt to make your own."

test("without AI on the server the app shows nothing about it", async ({ device }) => {
  const a = await device()
  await openList(a)
  await openPost(a, "Welcome")
  await expect(a.locator(".word-count")).toBeVisible()
  await expect(readButton(a)).toHaveCount(0)
  await block(a, "b_help").locator(".pp-content").click()
  await a.getByRole("button", { name: "Versions", exact: true }).click()
  await expect(versions(a)).toContainText("New version from the current text")
  await expect(versions(a).getByRole("button", { name: "Suggest wording" })).toHaveCount(0)
  await expect(versions(a).getByRole("button", { name: "Fix mistakes" })).toHaveCount(0)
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
  await sheet(a).getByRole("button", { name: "Allow and continue" }).click()
  const notes = sheet(a).locator(".read-note")
  await expect(notes).toHaveCount(2)
  await expect(notes.first()).toContainText("Question")
  await expect(sheet(a)).toContainText("19 AI requests left this month.")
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
  await sheet(a).getByRole("button", { name: "Allow and continue" }).click()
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
  await sheet(a).getByRole("button", { name: "Allow and continue" }).click()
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
  await sheet(a).getByRole("button", { name: "Allow and continue" }).click()
  await expect(sheet(a).getByRole("alert")).toHaveText("The AI couldn't be reached. Try again.")
  await expect(sheet(a)).toContainText("20 AI requests left this month.")
  await sheet(a).getByRole("button", { name: "Try again" }).click()
  await expect.poll(() => calls(server)).toEqual(["unavailable 529", "unavailable 529"])
})

withAi("AI switched off in settings hides Editor's read and suggestions", async ({ device }) => {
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
  await block(a, "b_help").locator(".pp-content").click()
  await a.getByRole("button", { name: "Versions", exact: true }).click()
  await expect(versions(a)).toContainText("New version from the current text")
  await expect(versions(a).getByRole("button", { name: "Suggest wording" })).toHaveCount(0)
  await expect(versions(a).getByRole("button", { name: "Fix mistakes" })).toHaveCount(0)
})

withAi("suggestions wait in the sheet, and only the one the writer keeps becomes a version", async ({ device, server }) => {
  const a = await device()
  await openList(a)
  await openPost(a, "Welcome")
  await openWording(a, "b_help")
  await send(a)
  await expect(wording(a)).toContainText("sends this post's title and text to Anthropic")
  expect(calls(server)).toEqual([])
  await allow(a)

  // The fake offers three; the one with a made-up price is dropped by the server's checks.
  await expect(suggestions(a)).toHaveCount(2)
  await expect(suggestions(a).first()).toContainText("Shorter")
  await expect(wording(a)).not.toContainText("4711")
  await expect(wording(a)).toContainText("19 AI requests left this month.")
  expect((await stored(server, a, "b_help")).variants).toHaveLength(1)
  await expect(block(a, "b_help").locator(".pp-content")).toHaveText(HELP)

  // Keeping one leaves the text in use alone, and doesn't make the other look out of date.
  await suggestions(a).nth(1).getByRole("button", { name: "Keep" }).click()
  await expect(suggestions(a).nth(1).getByRole("button", { name: "Kept" })).toBeDisabled()
  await expect(wording(a)).not.toContainText("edited this since")
  await expect(suggestions(a).first().getByRole("button", { name: "Keep" })).toBeEnabled()
  await a.keyboard.press("Escape")
  await expect(block(a, "b_help").locator(".pp-content")).toHaveText(HELP)

  await expect.poll(async () => (await stored(server, a, "b_help")).variants.length).toBe(2)
  const saved = await stored(server, a, "b_help")
  expect(saved.activeId).toBe("v_h1")
  expect(words(saved.variants[0])).toBe(HELP)
  expect(saved.variants[1]).toMatchObject({ source: "ai", mode: "rephrase", content: [{ text: `${HELP} And that was that.` }] })
  expect(saved.variants[1]!.stale).toBeUndefined()
})

withAi("using a suggestion switches to it and keeps the writer's text as a version", async ({ device, server }) => {
  const a = await device()
  await openList(a)
  await openPost(a, "Welcome")
  await openWording(a, "b_alt")
  await send(a)
  await allow(a)
  await expect(suggestions(a)).toHaveCount(2)
  // The shorter one has lost a word with alternatives, and says so before it's chosen.
  await expect(suggestions(a).first()).toContainText("Loses the link, formatting or choices on “best”.")
  await expect(suggestions(a).nth(1)).not.toContainText("Loses")
  await suggestions(a).nth(1).getByRole("button", { name: "Use" }).click()
  await expect(wording(a)).toBeHidden()
  await expect(block(a, "b_alt").locator(".pp-content")).toHaveText("Now I sit by the window and let the day arrive slowly. It's the best part of my day. And that was that.")
  await expect.poll(async () => (await stored(server, a, "b_alt")).variants.length).toBe(2)
  const saved = await stored(server, a, "b_alt")
  expect(words(saved.variants[0])).toBe("Now I sit by the window and let the day arrive slowly. It's the best part of my day.")
  expect(saved.activeId).toBe(saved.variants[1]!.id)
  expect(saved.variants[1]!.content.flatMap((r) => r.marks ?? []).map((m) => m.type)).toEqual(["alt", "alt"])
})

withAi("an edit that arrives while the AI is working is kept, and the late suggestion is marked", async ({ device, server }) => {
  const a = await device()
  await openList(a)
  await openPost(a, "Welcome")
  // Hold the answer back until the block has changed underneath it.
  let answer!: () => void
  const held = new Promise<void>((resolve) => { answer = resolve })
  await a.route("**/api/ai/suggest", async (route) => {
    const response = await route.fetch()
    await held
    await route.fulfill({ response })
  })
  await openWording(a, "b_help")
  await send(a)
  await allow(a)
  await expect(wording(a)).toContainText("Looking for other ways")

  const b = await device()
  await b.goto(a.url())
  await typeAtEnd(b, "b_help", " Edited meanwhile.")
  await expect(block(a, "b_help")).toContainText("Edited meanwhile.", { timeout: 30_000 })
  answer()

  await expect(suggestions(a)).toHaveCount(2)
  await expect(wording(a)).toContainText("You've edited this since.")
  await expect(block(a, "b_help").locator(".pp-content")).toHaveText(`${HELP} Edited meanwhile.`)
  await suggestions(a).first().getByRole("button", { name: "Keep" }).click()
  await a.keyboard.press("Escape")
  await expect(block(a, "b_help").locator(".pp-content")).toHaveText(`${HELP} Edited meanwhile.`)
  await expect.poll(async () => (await stored(server, a, "b_help")).variants.length).toBe(2)
  const saved = await stored(server, a, "b_help")
  expect(words(saved.variants.find((v) => v.id === saved.activeId))).toBe(`${HELP} Edited meanwhile.`)
  expect(saved.variants[1]).toMatchObject({ source: "ai", stale: true })
})

withAi("closing the sheet cancels the request, and every key typed after it stays", async ({ device, server }) => {
  const a = await device()
  await openList(a)
  await openPost(a, "Welcome")
  await typeAtEnd(a, "b_help", " [fake:slow]")
  await openWording(a, "b_help")
  const sent = a.waitForRequest("**/api/ai/suggest")
  await send(a)
  await allow(a)
  await sent
  await a.keyboard.press("Escape")
  await typeAtEnd(a, "b_help", " Typed straight away.")
  await expect.poll(() => calls(server)).toEqual(["cancelled"])
  await expect(block(a, "b_help").locator(".pp-content")).toHaveText(`${HELP} [fake:slow] Typed straight away.`)
  await expect.poll(async () => words((await stored(server, a, "b_help")).variants[0])).toBe(`${HELP} [fake:slow] Typed straight away.`)
  expect((await stored(server, a, "b_help")).variants).toHaveLength(1)
})

withAi("a full block asks the writer what to drop before it takes a suggestion", async ({ device, server }) => {
  const a = await device()
  await openList(a)
  await openPost(a, "Welcome")
  await block(a, "b_intro").locator(".pp-content").click()
  await a.getByRole("button", { name: "+ Version", exact: true }).click()
  await a.getByRole("button", { name: "+ Version", exact: true }).click()
  await expect(block(a, "b_intro")).toHaveAttribute("data-count", "5")
  const inUse = await block(a, "b_intro").locator(".pp-content").innerText()
  await openWording(a, "b_intro")
  await send(a)
  await allow(a)
  await expect(suggestions(a)).toHaveCount(2)
  await suggestions(a).nth(1).getByRole("button", { name: "Keep" }).click()

  // Nothing has gone yet, not even the older AI version, and the text in use isn't on offer.
  await expect(wording(a)).toContainText("A block holds up to 5 versions.")
  await expect(block(a, "b_intro")).toHaveAttribute("data-count", "5")
  await expect(wording(a).getByRole("button", { name: /^Delete version/ })).toHaveCount(4)
  await wording(a).getByRole("button", { name: "Back to the suggestions" }).click()
  await expect(suggestions(a)).toHaveCount(2)
  await suggestions(a).nth(1).getByRole("button", { name: "Keep" }).click()
  await wording(a).getByRole("button", { name: "Delete version: AI · tighten" }).click()

  await expect(suggestions(a).nth(1).getByRole("button", { name: "Kept" })).toBeVisible()
  await a.keyboard.press("Escape")
  await expect(block(a, "b_intro").locator(".pp-content")).toHaveText(inUse)
  await expect.poll(async () => (await stored(server, a, "b_intro")).variants.map((v) => v.mode ?? v.source)).toEqual(["human", "human", "human", "human", "rephrase"])
  expect((await stored(server, a, "b_intro")).variants.slice(0, 2).map((v) => v.id)).toEqual(["v_i1", "v_i2"])
})

withAi("suggestions when the AI is down, and when it would change nothing", async ({ device, server, allowErrors }) => {
  allowErrors(/status of 502/)
  const a = await device()
  await openList(a)
  await openPost(a, "Welcome")
  await typeAtEnd(a, "b_quote", " [fake:down]")
  await openWording(a, "b_help")
  await send(a)
  await allow(a)
  await expect(wording(a).getByRole("alert")).toHaveText("The AI couldn't be reached. Try again.")
  await wording(a).getByRole("button", { name: "Try again" }).click()
  await expect.poll(() => calls(server)).toEqual(["unavailable 529", "unavailable 529"])
  await a.keyboard.press("Escape")
  await typeAtEnd(a, "b_help", " [fake:nothing]")
  await a.keyboard.press("Escape")
  await block(a, "b_quote").locator(".pp-content").click({ clickCount: 3 })
  await a.keyboard.type("Quiet.")
  // A quote is someone's words: no wording is offered for it.
  await a.getByRole("button", { name: "Versions", exact: true }).click()
  await expect(versions(a).getByRole("button", { name: "Suggest wording" })).toHaveCount(0)
  await a.keyboard.press("Escape")
  await openWording(a, "b_help")
  await send(a)
  await expect(wording(a)).toContainText("No suggestions: the AI would leave this as it is.")
})

/* Fix mistakes: Versions, then "Fix mistakes". */
const fixing = (page: Page) => page.getByRole("dialog", { name: "Fix mistakes" })
const openFix = async (page: Page, id: string) => {
  await block(page, id).locator(".pp-content").click()
  await page.getByRole("button", { name: "Versions", exact: true }).click()
  await versions(page).getByRole("button", { name: "Fix mistakes" }).click()
  await expect(fixing(page)).toBeVisible()
}
const check = (page: Page) => fixing(page).getByRole("button", { name: "Check for mistakes" }).click()
const SLIPS = " I dont like teh 3 rooms."

withAi("fixes wait in the sheet; keeping them adds a version and leaves the writer's text in use", async ({ device, server }) => {
  const a = await device()
  await openList(a)
  await openPost(a, "Welcome")
  await typeAtEnd(a, "b_help", SLIPS)
  await openFix(a, "b_help")
  await check(a)
  await expect(fixing(a)).toContainText("sends this post's title and text to Anthropic")
  expect(calls(server)).toEqual([])
  await fixing(a).getByRole("button", { name: "Allow and continue" }).click()

  await expect(fixing(a)).toContainText("Missing apostrophe: “dont” → “don't”")
  await expect(fixing(a)).toContainText("Spelling: “teh” → “the”")
  // The fake also changes the number, which the server refuses.
  await expect(fixing(a)).not.toContainText("30")
  await expect(fixing(a).locator("ins.diff-add")).toHaveText(["don't", "the"])
  await expect(fixing(a)).toContainText("19 AI requests left this month.")
  await expect(block(a, "b_help").locator(".pp-content")).toHaveText(`${HELP}${SLIPS}`)

  await fixing(a).getByRole("button", { name: "Keep" }).click()
  await expect(fixing(a).getByRole("button", { name: "Kept" })).toBeDisabled()
  await a.keyboard.press("Escape")
  await expect(block(a, "b_help").locator(".pp-content")).toHaveText(`${HELP}${SLIPS}`)
  await expect.poll(async () => (await stored(server, a, "b_help")).variants.length).toBe(2)
  const saved = await stored(server, a, "b_help")
  expect(saved.activeId).toBe("v_h1")
  expect(saved.variants[1]).toMatchObject({ source: "ai", mode: "grammar", content: [{ text: `${HELP} I don't like the 3 rooms.` }] })
  expect(saved.variants[1]!.stale).toBeUndefined()
})

withAi("using fixes switches to them and keeps the writer's text and alternatives", async ({ device, server }) => {
  const a = await device()
  await openList(a)
  await openPost(a, "Welcome")
  await typeAtEnd(a, "b_alt", SLIPS)
  const before = await block(a, "b_alt").locator(".pp-content").innerText()
  await openFix(a, "b_alt")
  await check(a)
  await fixing(a).getByRole("button", { name: "Allow and continue" }).click()
  await fixing(a).getByRole("button", { name: "Use" }).click()
  await expect(fixing(a)).toBeHidden()
  await expect(block(a, "b_alt").locator(".pp-content")).toHaveText(before.replace("dont", "don't").replace("teh", "the"))
  await expect.poll(async () => (await stored(server, a, "b_alt")).variants.length).toBe(2)
  const saved = await stored(server, a, "b_alt")
  expect(words(saved.variants[0])).toBe(before)
  expect(saved.activeId).toBe(saved.variants[1]!.id)
  expect(saved.variants[1]!.content.flatMap((r) => r.marks ?? []).map((m) => m.type)).toEqual(["alt", "alt"])
})

withAi("fixes that arrive late are fitted to the newer text, flagged, and lose none of it", async ({ device, server }) => {
  const a = await device()
  await openList(a)
  await openPost(a, "Welcome")
  await typeAtEnd(a, "b_help", SLIPS)
  let answer!: () => void
  const held = new Promise<void>((resolve) => { answer = resolve })
  await a.route("**/api/ai/fix", async (route) => {
    const response = await route.fetch()
    await held
    await route.fulfill({ response })
  })
  await openFix(a, "b_help")
  await check(a)
  await fixing(a).getByRole("button", { name: "Allow and continue" }).click()
  await expect(fixing(a)).toContainText("Checking spelling")

  const b = await device()
  await b.goto(a.url())
  await expect(block(b, "b_help")).toContainText("teh 3 rooms")
  await typeAtEnd(b, "b_help", " Edited meanwhile.")
  await expect(block(a, "b_help")).toContainText("Edited meanwhile.", { timeout: 30_000 })
  answer()

  await expect(fixing(a)).toContainText("You've edited this since.")
  await fixing(a).getByRole("button", { name: "Use" }).click()
  await expect(block(a, "b_help").locator(".pp-content")).toHaveText(`${HELP} I don't like the 3 rooms. Edited meanwhile.`)
  await expect.poll(async () => (await stored(server, a, "b_help")).variants.length).toBe(2)
  const saved = await stored(server, a, "b_help")
  expect(words(saved.variants[0])).toBe(`${HELP}${SLIPS} Edited meanwhile.`)
  expect(saved.variants[1]).toMatchObject({ source: "ai", mode: "grammar", stale: true })
})

withAi("a full block asks what to drop before it takes the fixes, and a clean one has none", async ({ device, server }) => {
  const a = await device()
  await openList(a)
  await openPost(a, "Welcome")
  await openFix(a, "b_help")
  await check(a)
  await fixing(a).getByRole("button", { name: "Allow and continue" }).click()
  await expect(fixing(a)).toContainText("No mistakes found.")
  await a.keyboard.press("Escape")

  await typeAtEnd(a, "b_intro", " teh end")
  await a.getByRole("button", { name: "+ Version", exact: true }).click()
  await a.getByRole("button", { name: "+ Version", exact: true }).click()
  await expect(block(a, "b_intro")).toHaveAttribute("data-count", "5")
  const inUse = await block(a, "b_intro").locator(".pp-content").innerText()
  await openFix(a, "b_intro")
  await check(a)
  await fixing(a).getByRole("button", { name: "Keep" }).click()
  await expect(fixing(a)).toContainText("A block holds up to 5 versions.")
  await expect(block(a, "b_intro")).toHaveAttribute("data-count", "5")
  await expect(fixing(a).getByRole("button", { name: /^Delete version/ })).toHaveCount(4)
  await fixing(a).getByRole("button", { name: "Delete version: AI · tighten" }).click()
  await expect(fixing(a).getByRole("button", { name: "Kept" })).toBeVisible()
  await a.keyboard.press("Escape")
  await expect(block(a, "b_intro").locator(".pp-content")).toHaveText(inUse)
  await expect.poll(async () => (await stored(server, a, "b_intro")).variants.map((v) => v.mode ?? v.source)).toEqual(["human", "human", "human", "human", "grammar"])
})
