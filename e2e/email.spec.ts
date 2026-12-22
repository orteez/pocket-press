import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, test } from "./fixtures.ts"
import { TestServer } from "./server.ts"

const fake = new URL("./fake-postmark.mjs", import.meta.url).href

/** A server that emails through the fake Postmark, and what it has sent. `down` starts with an outage. */
const startMailed = async (env: Record<string, string> = {}, down = false) => {
  const dir = mkdtempSync(join(tmpdir(), "pp-mail-"))
  const outbox = join(dir, "outbox")
  writeFileSync(outbox, "")
  const outage = (on: boolean) => (on ? writeFileSync(`${outbox}.down`, "") : rmSync(`${outbox}.down`, { force: true }))
  outage(down)
  const server = await TestServer.start({
    NODE_OPTIONS: `--import ${fake}`, FAKE_POSTMARK_OUTBOX: outbox,
    POSTMARK_TOKEN: "test-token", MAIL_FROM: "hello@mail.test", PUBLIC_URL: "$URL", ...env
  })
  const mailTo = (email: string) =>
    readFileSync(outbox, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { To: string; Subject: string; TextBody: string }).filter((m) => m.To === email)
  return { server, outage, mailTo, stop: async () => { await server.stop(); rmSync(dir, { recursive: true, force: true }) } }
}

test("with email on, the link arrives by mail, signs the phone in, and never reaches the server log", async ({ device }) => {
  const { server: mailed, mailTo, stop } = await startMailed()
  try {
    const phone = await device(null)
    await phone.goto(mailed.url)
    await phone.getByLabel("Email").fill("amy@example.com")
    await phone.getByRole("button", { name: "Send sign-in link" }).click()
    await expect(phone.getByRole("heading", { name: "Check your email" })).toBeVisible()
    await expect(phone.getByRole("link", { name: "Open sign-in link" })).toHaveCount(0)

    let link = ""
    await expect.poll(() => {
      link = mailTo("amy@example.com")[0]?.TextBody.match(/https?:\/\/\S+/)?.[0] ?? ""
      return link
    }).toContain(`${mailed.url}/?signin=`)
    await phone.goto(link)
    await expect(phone.locator(".account-email")).toHaveText("Signed in as amy@example.com")
    expect(mailed.log).not.toContain(new URL(link).searchParams.get("signin")!)
    expect(mailed.log).not.toContain("signin=")
  } finally {
    await stop()
  }
})

test("half of the email settings stops the server at startup", async () => {
  await expect(TestServer.start({ POSTMARK_TOKEN: "test-token" })).rejects.toThrow("MAIL_FROM is missing")
})

test("an invitation is emailed, and an admin sees when emails stop going out", async ({ device }) => {
  const mailed = await startMailed({ SIGNUPS: "invite", ADMIN_EMAILS: "boss@example.com" })
  try {
    const boss = await device(null)
    await boss.goto(mailed.server.url)
    await boss.getByLabel("Email").fill("boss@example.com")
    await boss.getByRole("button", { name: "Send sign-in link" }).click()
    await expect.poll(() => mailed.mailTo("boss@example.com").length).toBe(1)
    await boss.goto(mailed.mailTo("boss@example.com")[0]!.TextBody.match(/https?:\/\/\S+/)![0])
    await boss.locator(".account-email").click()
    await boss.getByRole("button", { name: /^Invites/ }).click()
    await boss.getByLabel("Email to invite").fill("friend@example.com")
    await boss.getByRole("button", { name: "Invite", exact: true }).click()
    await expect(boss.getByRole("status")).toContainText("friend@example.com is invited. We're emailing them an invitation.")
    await expect.poll(() => mailed.mailTo("friend@example.com").map((m) => m.Subject)).toEqual(["You're invited to PocketPress"])
    await expect(boss.getByRole("alert")).toHaveCount(0)

    // Inviting them again only renews it.
    await boss.getByLabel("Email to invite").fill("friend@example.com")
    await boss.getByRole("button", { name: "Invite", exact: true }).click()
    await expect(boss.getByRole("status")).toContainText("We didn't email them this time.")

    mailed.outage(true)
    await boss.getByLabel("Email to invite").fill("other@example.com")
    await boss.getByRole("button", { name: "Invite", exact: true }).click()
    await expect(boss.getByRole("status")).toContainText("other@example.com")
    await expect.poll(() => mailed.server.log).toContain("Sending an invitation failed")
    const trouble = "1 of 3 emails couldn't be sent in the last hour, so sign-in links may not arrive. The server log says why."
    await boss.reload()
    await expect(boss.getByRole("alert")).toHaveText(trouble)
    await boss.getByRole("button", { name: "‹ Account" }).click()
    await expect(boss.getByRole("alert")).toHaveText(trouble)
    expect(mailed.mailTo("friend@example.com")).toHaveLength(1)
    expect(mailed.server.log).not.toMatch(/(friend|other)@example\.com/)
  } finally {
    await mailed.stop()
  }
})

test("while email is failing, the sign-in page says so and what still works, before an address is typed", async ({ device }) => {
  const mailed = await startMailed({}, true)
  try {
    const phone = await device(null)
    await phone.goto(mailed.server.url.replace("127.0.0.1", "localhost"))
    const note = phone.getByRole("status")
    await expect(note).toContainText("We're having trouble sending email right now")
    await expect(note).toContainText("your password")
    // Still there on the page someone waits at, and the same for any address.
    await phone.getByLabel("Email").fill("nobody@example.com")
    await phone.getByRole("button", { name: "Send sign-in link" }).click()
    await expect(phone.getByRole("heading", { name: "Check your email" })).toBeVisible()
    await expect(note).toContainText("We're having trouble sending email right now")
  } finally {
    await mailed.stop()
  }
})

test("someone already waiting for a link is told when email turns out to be failing", async ({ device }) => {
  const mailed = await startMailed()
  try {
    const phone = await device(null)
    await phone.clock.install()
    await phone.goto(mailed.server.url)
    await phone.getByLabel("Email").fill("amy@example.com")
    await phone.getByRole("button", { name: "Send sign-in link" }).click()
    await expect(phone.getByRole("heading", { name: "Check your email" })).toBeVisible()
    await expect(phone.getByRole("status")).toHaveCount(0)
    // The server's own check found an outage meanwhile.
    await phone.route("**/api/status", async (route) => {
      const response = await route.fetch()
      await route.fulfill({ response, json: { ...await response.json(), emailFailing: true } })
    })
    await phone.clock.fastForward(12_000)
    await expect(phone.getByRole("status")).toContainText("We're having trouble sending email right now")
    await expect(phone.getByRole("heading", { name: "Check your email" })).toBeVisible()
  } finally {
    await mailed.stop()
  }
})
