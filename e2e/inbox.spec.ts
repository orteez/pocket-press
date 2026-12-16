import type { Page } from "@playwright/test"
import { apiAs, expect, openList, test } from "./fixtures.ts"

interface Fragment { fragmentId: string; text: string; usedIn: string | null }
interface Draft { blocks: Array<{ variants: Array<{ content: Array<{ text: string }> }> }> }

const box = (page: Page) => page.getByLabel("Fragment")
const state = (page: Page) => page.locator(".capture-state")
const fragmentTexts = (page: Page) => page.locator(".inbox > .fragment-list .fragment-text")

/** Open quick capture, as the home-screen shortcut does, and wait for the box to take the keyboard. */
const jot = async (page: Page) => {
  await page.goto("/?view=capture")
  await expect(box(page)).toBeFocused()
}

/** Wait until the service worker has the app cached, so it can start with no connection. */
const readyOffline = async (page: Page) => {
  await page.evaluate(() => navigator.serviceWorker.ready)
  await expect.poll(() => page.evaluate(async () => Boolean(await caches.match("/")))).toBe(true)
}

test("the home-screen shortcut opens a focused box that saves as you type", async ({ device, server }) => {
  const a = await device()
  const api = apiAs(server, a)
  await jot(a)
  await a.keyboard.type("Kettle as a writing timer")
  await expect(state(a)).toHaveText(/^Saved/)
  // The address now points at this fragment, so a reload edits it rather than starting over.
  await expect(a).toHaveURL(/view=capture&fragment=f_/)
  await a.reload()
  await expect(box(a)).toHaveValue("Kettle as a writing timer")
  await expect.poll(async () => (await api<Array<Fragment>>("/fragments")).body.map((f) => f.text)).toEqual(["Kettle as a writing timer"])

  await a.getByRole("button", { name: "Done" }).click()
  await expect(a.getByRole("heading", { name: "Inbox" })).toBeVisible()
  await expect(fragmentTexts(a)).toHaveText(["Kettle as a writing timer"])

  // Tap to edit.
  await fragmentTexts(a).first().click()
  await expect(box(a)).toHaveValue("Kettle as a writing timer")
  await expect(box(a)).toBeFocused()
  await box(a).press("End")
  await a.keyboard.type(", 4 minutes")
  await a.getByRole("button", { name: "‹ Inbox" }).click()
  await expect(fragmentTexts(a)).toHaveText(["Kettle as a writing timer, 4 minutes"])
  await expect.poll(async () => (await api<Array<Fragment>>("/fragments")).body.map((f) => f.text)).toEqual(["Kettle as a writing timer, 4 minutes"])
})

test("the share sheet lands as a new fragment", async ({ device, server }) => {
  const a = await device()
  const api = apiAs(server, a)
  await a.goto(`/share?title=${encodeURIComponent("A good read")}&text=${encodeURIComponent("On slow mornings")}&url=${encodeURIComponent("https://example.com/slow")}`)
  await expect(box(a)).toHaveValue("On slow mornings\nhttps://example.com/slow")
  await expect(a).toHaveURL(/\/\?view=capture&fragment=f_/)
  await expect.poll(async () => (await api<Array<Fragment>>("/fragments")).body.map((f) => f.text)).toEqual(["On slow mornings\nhttps://example.com/slow"])
  // Reloading doesn't save it twice.
  await a.reload()
  await expect(box(a)).toHaveValue("On slow mornings\nhttps://example.com/slow")
  await a.getByRole("button", { name: "Done" }).click()
  await expect(fragmentTexts(a)).toHaveCount(1)
})

test("jotting works with the app started offline, and syncs once back online", async ({ device, server }) => {
  const a = await device()
  const api = apiAs(server, a)
  await openList(a)
  await readyOffline(a)

  await a.context().setOffline(true)
  await a.goto("/?view=capture")
  await expect(box(a)).toBeFocused()
  await a.keyboard.type("Idea at the bus stop")
  await expect(state(a)).toHaveText("Saved on this device")
  await a.getByRole("button", { name: "+ Another" }).click()
  await expect(box(a)).toHaveValue("")
  await a.keyboard.type("And another on the bus")
  await a.getByRole("button", { name: "Done" }).click()
  await expect(fragmentTexts(a)).toHaveText(["And another on the bus", "Idea at the bus stop"])
  await expect(a.locator(".inbox .post-meta").first()).toContainText("on this device only")

  await a.context().setOffline(false)
  await expect.poll(async () => (await api<Array<Fragment>>("/fragments")).body.map((f) => f.text).sort())
    .toEqual(["And another on the bus", "Idea at the bus stop"])
  await expect(a.locator(".inbox .post-meta").first()).not.toContainText(/syncing|on this device/)
})

test("an emptied fragment is thrown away", async ({ device }) => {
  const a = await device()
  await jot(a)
  await a.keyboard.type("never mind")
  await expect(state(a)).toHaveText(/^Saved/)
  await box(a).fill("")
  await a.getByRole("button", { name: "Done" }).click()
  await expect(a.getByText("Nothing waiting.")).toBeVisible()
})

test("selected fragments become a post, oldest first, and leave the inbox", async ({ device, server }) => {
  const a = await device()
  const api = apiAs(server, a)
  await jot(a)
  await a.keyboard.type("Opening line")
  await a.getByRole("button", { name: "+ Another" }).click()
  await a.keyboard.type("Not this one")
  await a.getByRole("button", { name: "+ Another" }).click()
  await a.keyboard.type("Second point\nThird point")
  await a.getByRole("button", { name: "Done" }).click()

  await a.getByRole("button", { name: "‹ Posts" }).click()
  await expect(a.locator(".inbox-count")).toHaveText("3")
  await a.getByRole("button", { name: /^Inbox/ }).click()

  await a.getByLabel("Select “Second point").check()
  await a.getByLabel("Select “Opening line").check()
  await a.getByRole("button", { name: "Start a post (2)" }).click()
  await expect(a.locator(".title-input")).toBeVisible()
  await expect(a.locator(".ProseMirror .pp-content")).toHaveText(["Opening line", "Second point", "Third point"])
  const postId = new URL(a.url()).searchParams.get("post")!
  await a.locator(".title-input").fill("Built from fragments")
  await expect.poll(async () => (await api<Draft>(`/posts/${postId}`)).body?.blocks?.length).toBe(3)

  await a.getByRole("button", { name: "‹ Posts" }).click()
  await expect(a.locator(".inbox-count")).toHaveText("1")
  await a.getByRole("button", { name: /^Inbox/ }).click()
  await expect(fragmentTexts(a)).toHaveText(["Not this one"])
  await a.getByText("Used in posts (2)").click()
  await expect(a.locator(".used-fragments").getByRole("button", { name: "Built from fragments" })).toHaveCount(2)
  const used = (await api<Array<Fragment>>("/fragments")).body.filter((f) => f.usedIn === postId)
  expect(used).toHaveLength(2)
})

test("fragments sync between phones, deletes too", async ({ device }) => {
  const a = await device()
  await jot(a)
  await a.keyboard.type("Written on A")
  await expect(state(a)).toHaveText("Saved")

  const b = await device()
  await b.goto("/?view=inbox")
  await expect(fragmentTexts(b)).toHaveText(["Written on A"])
  await b.getByRole("button", { name: "Delete “Written on A”" }).click()
  await expect(b.getByText("Nothing waiting.")).toBeVisible()
  await expect(b.locator(".undo-bar")).toContainText("Fragment deleted")

  // The delete goes out once the Undo runs out.
  await a.getByRole("button", { name: "Done" }).click()
  await expect(a.getByText("Nothing waiting.")).toBeVisible({ timeout: 20_000 })
})

test("deleting several fragments is one toast, and Undo brings them all back", async ({ device, server }) => {
  const a = await device()
  const api = apiAs(server, a)
  for (const text of ["First", "Second", "Third"]) {
    await jot(a)
    await a.keyboard.type(text)
    await expect(state(a)).toHaveText(/^Saved/)
  }
  await a.goto("/?view=inbox")
  await expect(fragmentTexts(a)).toHaveCount(3)
  for (const t of ["First", "Second", "Third"]) await a.getByRole("checkbox", { name: new RegExp(t) }).check()
  await a.locator(".selection-bar").getByRole("button", { name: "Delete" }).click()
  await expect(a.locator(".undo-bar")).toContainText("3 fragments deleted")
  await expect(fragmentTexts(a)).toHaveCount(0)
  await a.getByRole("button", { name: "Undo" }).click()
  await expect(fragmentTexts(a)).toHaveCount(3)
  await a.waitForTimeout(7000)
  await expect(fragmentTexts(a)).toHaveCount(3)
  expect((await api<Array<Fragment>>("/fragments")).body).toHaveLength(3)
})
