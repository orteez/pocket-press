import { apiAs, expect, openList, openPost, test } from "./fixtures.ts"

test("a publish the spam checks refuse says why in the publish sheet", async ({ device, server, allowErrors }) => {
  allowErrors(/status of 422/)
  const a = await device()
  const api = apiAs(server, a)
  await openList(a)
  const t = new Date().toISOString()
  const synced = await api("/posts/offer/sync", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({
      title: "Offer", order: ["b1"],
      ops: [{ opId: "o1", blockId: "b1", baseRev: 0, block: {
        id: "b1", type: "paragraph", rev: 0, activeId: "v",
        variants: [{ id: "v", source: "human", createdAt: t, content: [{ text: "See " }, { text: "this", marks: [{ type: "link", href: "https://iplogger.org/x" }] }] }]
      } }]
    })
  })
  expect(synced.status).toBe(200)

  await openList(a)
  await openPost(a, "Offer")
  await a.locator(".topbar").getByRole("button", { name: "Publish" }).tap()
  const sheet = a.getByRole("dialog", { name: "Publish" })
  await sheet.getByLabel("Blog name").fill("Slow Notes")
  await sheet.getByLabel("Address").fill("amy")
  await sheet.getByRole("button", { name: "Create blog" }).tap()
  await sheet.getByRole("button", { name: "Publish", exact: true }).tap()
  await expect(sheet.getByRole("alert")).toHaveText("We can't publish links or mentions of iplogger.org, because it's used to track or mislead readers. Remove it and try again.")
  await expect(sheet.locator(".publish-status")).toContainText("Not published")
})
