import { block, expect, openList, openPost, openVersions, test } from "./fixtures.ts"
import { TestServer } from "./server.ts"

/** Small things on a small phone (320x568). */
const withAi = test.extend<{ server: TestServer }>({
  server: async ({}, use, info) => {
    const server = await TestServer.start({ AI_FAKE: "1" })
    await use(server)
    await server.stop()
    if (info.status !== info.expectedStatus) await info.attach("server.log", { body: server.log })
  }
})

const SMALL = { width: 320, height: 568 }

withAi("the AI actions under a block's versions are two separate finger-sized buttons", async ({ device }) => {
  const a = await device()
  await a.setViewportSize(SMALL)
  await openList(a)
  await openPost(a, "Welcome")
  await openVersions(a, "b_help")
  const sheet = a.getByRole("dialog", { name: "Versions" })
  await expect(sheet.getByRole("button", { name: "Fix mistakes" })).toBeVisible()
  await expect.poll(async () => {
    const s = (await sheet.getByRole("button", { name: "Suggest wording" }).boundingBox())!
    const f = (await sheet.getByRole("button", { name: "Fix mistakes" }).boundingBox())!
    return {
      apart: f.x - (s.x + s.width) >= 16 || f.y >= s.y + s.height,
      tall: s.height >= 44 && f.height >= 44,
      onScreen: f.x + f.width <= SMALL.width
    }
  }).toEqual({ apart: true, tall: true, onScreen: true })
})

test("a post's excerpt in the list starts at its prose, not its heading", async ({ device }) => {
  const a = await device()
  await openList(a)
  await expect(a.locator(".post-open", { hasText: "Welcome" }).locator(".post-excerpt")).toHaveText(/^I used to treat mornings as a race\./)
})

test("a divider has the same room above and below it", async ({ device }) => {
  const a = await device()
  await a.setViewportSize(SMALL)
  await openList(a)
  await openPost(a, "Welcome")
  await expect.poll(async () => {
    const line = (await a.locator(".pp-editor hr").boundingBox())!
    // The text on either side of it.
    const above = (await block(a, "b_quote").locator(".pp-content").boundingBox())!
    const below = (await block(a, "b_conflict").locator(".pp-content").boundingBox())!
    return Math.abs((line.y - (above.y + above.height)) - (below.y - (line.y + line.height)))
  }).toBeLessThanOrEqual(1)
})
