import { expect, test } from "./fixtures.ts"

const html = { accept: "text/html,application/xhtml+xml,*/*;q=0.8" }

test("an unknown /api or /mcp address answers in JSON, even to a browser, never with the app", async ({ server, request }) => {
  for (const path of ["/api/nothing-here", "/api/", "/mcp/nothing-here"]) {
    const res = await request.get(`${server.url}${path}`, { headers: html })
    expect(res.status(), path).toBe(404)
    expect(res.headers()["content-type"], path).toContain("application/json")
  }
  // Real routes are unaffected, and so is the app's own fallback.
  expect((await request.get(`${server.url}/api/status`)).status()).toBe(200)
  const share = await request.get(`${server.url}/share?text=hi`, { headers: html })
  expect(share.status()).toBe(200)
  expect(await share.text()).toContain('<div id="root">')
})

test("the app's scripts are compressed, the API's JSON is not", async ({ server }) => {
  const index = await (await fetch(`${server.url}/`, { headers: html })).text()
  const script = /src="(\/assets\/[^"]+\.js)"/.exec(index)![1]!
  const plain = (await (await fetch(`${server.url}${script}`, { headers: { "accept-encoding": "identity" } })).arrayBuffer()).byteLength
  const zipped = await fetch(`${server.url}${script}`, { headers: { "accept-encoding": "gzip" } })
  expect(zipped.headers.get("cache-control")).toContain("immutable")
  // fetch decodes the body itself, so look at what the server said it sent.
  expect(zipped.headers.get("content-encoding")).toBe("gzip")
  expect((await zipped.arrayBuffer()).byteLength).toBe(plain)
  expect((await fetch(`${server.url}/api/status`, { headers: { "accept-encoding": "gzip" } })).headers.get("content-encoding")).toBeNull()
})

test("a gateway error during a deploy starts the cached app instead of the error page", async ({ device }) => {
  const page = await device()
  await page.goto("/")
  await page.evaluate(() => navigator.serviceWorker.ready)
  // The worker precaches the shell on install; wait for it.
  await expect.poll(() => page.evaluate(async () => Boolean(await caches.match("/")))).toBe(true)
  await page.context().route("**/", (route) => route.fulfill({ status: 502, contentType: "text/html", body: "<h1>Bad Gateway</h1>" }), { times: 3 })
  await page.reload()
  await expect(page.locator("#root")).not.toBeEmpty()
  await expect(page.getByText("Bad Gateway")).toHaveCount(0)
})

test("a screen never opened, and the sign-in screen, still open with no connection", async ({ device }) => {
  const page = await device()
  await page.goto("/")
  await page.evaluate(() => navigator.serviceWorker.ready)
  // Every file the build made is cached, not only those the start page names.
  await expect.poll(() => page.evaluate(async () => {
    const manifest = await (await fetch("/asset-manifest.json")).json() as Record<string, { file: string }>
    const missing = await Promise.all(Object.values(manifest).map(async (e) => !(await caches.match(`/${e.file}`))))
    return missing.filter(Boolean).length
  })).toBe(0)

  await page.context().setOffline(true)
  await page.reload()
  await page.locator(".account-link").click()
  await expect(page.locator(".profile-email")).toHaveText("writer@example.com")
  await page.getByRole("button", { name: "Sign out" }).click()
  await page.locator(".confirm-actions .danger-btn").click()
  await expect(page.getByLabel("Email")).toBeVisible()
})
