import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, test } from "./fixtures.ts"
import { TestServer } from "./server.ts"

const fake = new URL("./fake-postmark.mjs", import.meta.url).href

test("with email on, the link arrives by mail, signs the phone in, and never reaches the server log", async ({ device }) => {
  const dir = mkdtempSync(join(tmpdir(), "pp-mail-"))
  const outbox = join(dir, "outbox")
  const mailed = await TestServer.start({
    NODE_OPTIONS: `--import ${fake}`, FAKE_POSTMARK_OUTBOX: outbox,
    POSTMARK_TOKEN: "test-token", MAIL_FROM: "hello@mail.test", PUBLIC_URL: "$URL"
  })
  try {
    const phone = await device(null)
    await phone.goto(mailed.url)
    await phone.getByLabel("Email").fill("amy@example.com")
    await phone.getByRole("button", { name: "Send sign-in link" }).click()
    await expect(phone.getByRole("heading", { name: "Check your email" })).toBeVisible()
    await expect(phone.getByRole("link", { name: "Open sign-in link" })).toHaveCount(0)

    let link = ""
    await expect.poll(() => {
      const messages = readFileSync(outbox, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { To: string; TextBody: string })
      link = messages.find((m) => m.To === "amy@example.com")?.TextBody.match(/https?:\/\/\S+/)?.[0] ?? ""
      return link
    }).toContain(`${mailed.url}/?signin=`)
    await phone.goto(link)
    await expect(phone.locator(".account-email")).toHaveText("Signed in as amy@example.com")
    expect(mailed.log).not.toContain(new URL(link).searchParams.get("signin")!)
    expect(mailed.log).not.toContain("signin=")
  } finally {
    await mailed.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("half of the email settings stops the server at startup", async () => {
  await expect(TestServer.start({ POSTMARK_TOKEN: "test-token" })).rejects.toThrow("MAIL_FROM is missing")
})
