import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { apiAs, expect, test } from "./fixtures.ts"
import { TestServer } from "./server.ts"

const fake = new URL("./fake-postmark.mjs", import.meta.url).href

/** A server that emails through the fake Postmark, and what it has sent. */
const startMailed = async () => {
  const dir = mkdtempSync(join(tmpdir(), "pp-subscribers-"))
  const outbox = join(dir, "outbox")
  writeFileSync(outbox, "")
  const server = await TestServer.start({
    NODE_OPTIONS: `--import ${fake}`, FAKE_POSTMARK_OUTBOX: outbox,
    POSTMARK_TOKEN: "test-token", MAIL_FROM: "hello@mail.test", PUBLIC_URL: "$URL"
  })
  const linkTo = async (email: string, pattern: RegExp) => {
    let link = ""
    await expect.poll(() => {
      const mail = readFileSync(outbox, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { To: string; TextBody: string })
      link = mail.filter((m) => m.To === email).at(-1)?.TextBody.match(pattern)?.[0] ?? ""
      return link
    }).not.toBe("")
    return link
  }
  return { server, linkTo, stop: async () => { await server.stop(); rmSync(dir, { recursive: true, force: true }) } }
}

test("a reader joins a blog's list from a post, and the writer sees and exports it", async ({ device }) => {
  // Two phones, four emails and three exports: long on a busy machine.
  test.slow()
  const { server, linkTo, stop } = await startMailed()
  try {
    const writer = await device(null)
    await writer.goto(server.url)
    await writer.getByLabel("Email").fill("amy@example.com")
    await writer.getByRole("button", { name: "Send sign-in link" }).click()
    await writer.goto(await linkTo("amy@example.com", /https?:\/\/\S+signin=\S+/))
    await expect(writer.locator(".account-email")).toHaveText("Signed in as amy@example.com")
    const api = apiAs(server, writer)
    const json = (method: string, body: unknown) => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
    expect((await api("/blog", json("PUT", { handle: "amy", title: "Slow Notes", description: "", themeId: "night" }))).status).toBe(200)
    const synced = await api<{ post: { version: number } }>("/posts/p1/sync", json("POST", {
      title: "Kettle time", order: ["b1"],
      ops: [{ opId: "o1", blockId: "b1", baseRev: 0, block: { id: "b1", type: "paragraph", rev: 0, activeId: "v", variants: [{ id: "v", content: [{ text: "Words" }], source: "human", createdAt: "2026-01-01T00:00:00.000Z" }] } }]
    }))
    expect((await api("/posts/p1/publish", json("POST", { expectedVersion: synced.body.post.version, themeId: null }))).status).toBe(200)

    const reader = await device(null)
    await reader.goto(`${server.url}/@amy/kettle-time`)
    await reader.getByLabel("Join the email list").fill("Reader@Example.com")
    await reader.getByRole("button", { name: "Subscribe" }).click()
    await expect(reader.getByRole("heading", { name: "Check your email" })).toBeVisible()
    await reader.goto(await linkTo("reader@example.com", /https?:\/\/\S+\/subscribe\/confirm\S+/))
    await reader.getByRole("button", { name: "Confirm" }).click()
    await expect(reader.getByRole("heading", { name: "You're on the list" })).toBeVisible()

    await writer.goto(`${server.url}/?view=blog`)
    const section = writer.getByRole("region", { name: "Email subscribers" })
    await expect(section).toContainText("1 subscriber.")
    await expect(section).toContainText("reader@example.com")
    const download = writer.waitForEvent("download")
    await section.getByRole("button", { name: "Export subscribers (.csv)" }).click()
    const csv = readFileSync(await (await download).path(), "utf8")
    expect(csv.split("\r\n")[0]).toBe('"email","status","confirmed_at","unsubscribed_at"')
    expect(csv).toContain('"reader@example.com","confirmed",')

    await writer.goto(`${server.url}/?view=account`)
    const zipped = writer.waitForEvent("download")
    await writer.getByRole("button", { name: "Export everything (.zip)" }).click()
    // Stored without compression, so the file's text is there to read.
    const zip = readFileSync(await (await zipped).path(), "utf8")
    expect(zip).toContain("subscribers.csv")
    expect(zip).toContain('"reader@example.com","confirmed",')

    await reader.goto(await linkTo("reader@example.com", /https?:\/\/\S+\/unsubscribe\S+/))
    await reader.getByRole("button", { name: "Unsubscribe" }).click()
    await expect(reader.getByRole("heading", { name: "You've unsubscribed" })).toBeVisible()
    await writer.goto(`${server.url}/?view=blog`)
    await expect(writer.getByRole("region", { name: "Email subscribers" })).toContainText("0 subscribers.")
  } finally {
    await stop()
  }
})
