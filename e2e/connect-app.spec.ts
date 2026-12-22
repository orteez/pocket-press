import { createHash } from "node:crypto"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { fileURLToPath } from "node:url"
import { apiAs, confirmSheet, expect, openList, test as base } from "./fixtures.ts"
import { connectMcp } from "./mcp.ts"
import { TestServer } from "./server.ts"

/**
 * An app connecting through OAuth, in a real browser: the app's description comes from a stand-in
 * (fake-assistant.mjs), and the writer is sent back to a small web server playing the app.
 */
interface App {
  /** Where to send the writer's browser. */
  readonly url: (server: TestServer) => string
  /** What the browser brought back, once it has. */
  readonly answer: () => URLSearchParams | undefined
  readonly tokens: (server: TestServer) => Promise<{ access_token: string; scope: string }>
}
const test = base.extend<{ app: App }>({
  server: async ({}, use, info) => {
    const server = await TestServer.start({ NODE_OPTIONS: `--import ${fileURLToPath(new URL("fake-assistant.mjs", import.meta.url))}` })
    await use(server)
    await server.stop()
    if (info.status !== info.expectedStatus) await info.attach("server.log", { body: server.log })
  },
  app: async ({}, use) => {
    let answer: URLSearchParams | undefined
    const site = createServer((req, res) => {
      const url = new URL(req.url!, "http://x")
      if (url.pathname === "/callback") answer = url.searchParams
      res.setHeader("content-type", "text/html").end("<!doctype html><title>Helper</title><link rel=icon href=data:,><h1>Back in Helper</h1>")
    })
    await new Promise<void>((r) => site.listen(0, "127.0.0.1", r))
    const client_id = "https://assistant.test/client.json"
    const redirect_uri = `http://127.0.0.1:${(site.address() as AddressInfo).port}/callback`
    const code_verifier = "e2e-verifier-e2e-verifier-e2e-verifier-e2e-verifier"
    await use({
      url: (server) => `${server.url}/oauth/authorize?${new URLSearchParams({
        response_type: "code", client_id, redirect_uri, code_challenge: createHash("sha256").update(code_verifier).digest("base64url"), code_challenge_method: "S256", state: "abc", resource: `${server.url}/mcp`
      })}`,
      answer: () => answer,
      tokens: async (server) => {
        const res = await fetch(`${server.url}/oauth/token`, { method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", client_id, redirect_uri, code: answer!.get("code")!, code_verifier, resource: `${server.url}/mcp` }) })
        expect(res.status).toBe(200)
        return (await res.json()) as { access_token: string; scope: string }
      }
    })
    await new Promise((r) => { site.closeAllConnections(); site.close(r) })
  }
})
const heading = "Let this app connect to your PocketPress?"

test("a writer lets an app in, it suggests a version, and Disconnect cuts it off", async ({ device, server, app }) => {
  const a = await device()
  await openList(a)
  await a.goto(app.url(server))
  await expect(a.getByRole("heading", { name: heading })).toBeVisible()
  await expect(a.locator(".host")).toHaveText("assistant.test")
  await expect(a.locator("main")).toContainText("It calls itself “Helper”.")
  // Nothing sideways on a phone.
  expect(await a.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0)
  await a.getByRole("button", { name: "Allow", exact: true }).click()
  await expect(a.getByRole("heading", { name: "Back in Helper" })).toBeVisible()
  expect([app.answer()!.get("state"), app.answer()!.get("iss")]).toEqual(["abc", server.url])

  const { access_token, scope } = await app.tokens(server)
  expect(scope).toBe("read suggest")
  const mcp = await connectMcp(server.url, access_token)
  const [post] = (await apiAs(server, a)<Array<{ postId: string }>>("/posts")).body
  expect((await mcp.tool!("add_version", { postId: post!.postId, blockId: "b_quote", text: "The kettle can wait too." })).isError).toBe(false)

  await openList(a)
  await a.getByRole("button", { name: "Assistants" }).click()
  await expect(a.locator(".token-name")).toHaveText(["Helper"])
  await expect(a.locator(".token-list .post-meta")).toContainText("assistant.test · reads and suggests · Connected")
  await a.getByRole("button", { name: "Disconnect Helper" }).click()
  await confirmSheet(a, "Disconnect")
  await expect(a.locator(".posts-empty")).toHaveText("No assistants connected.")
  expect((await connectMcp(server.url, access_token)).status).toBe(401)
})

test("someone signed out signs in first, then sees the same request", async ({ device, server, app }) => {
  const a = await device(null)
  await a.goto(app.url(server))
  await expect(a.getByText("Sign in to connect the app.")).toBeVisible()
  await a.getByLabel("Email").fill("writer@example.com")
  await a.getByRole("button", { name: "Send sign-in link" }).click()
  await a.getByRole("link", { name: "Open sign-in link" }).click()
  await expect(a.getByRole("heading", { name: heading })).toBeVisible()
  await a.getByRole("button", { name: "Allow reading only" }).click()
  await expect(a.getByRole("heading", { name: "Back in Helper" })).toBeVisible()
  expect((await app.tokens(server)).scope).toBe("read")
  // Asked once: opening the app later doesn't bring it back.
  await openList(a)
  await a.getByRole("button", { name: "Assistants" }).click()
  await expect(a.locator(".token-list .post-meta")).toContainText("reads only")
})

test("Cancel goes back to the app with a no", async ({ device, server, app }) => {
  const a = await device()
  await a.goto(app.url(server))
  await a.getByRole("button", { name: "Cancel" }).click()
  await expect(a.getByRole("heading", { name: "Back in Helper" })).toBeVisible()
  expect([app.answer()!.get("error"), app.answer()!.get("code")]).toEqual(["access_denied", null])
})
