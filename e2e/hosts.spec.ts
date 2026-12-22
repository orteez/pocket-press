import { request } from "node:http"
import { expect, test } from "./fixtures.ts"
import { TestServer } from "./server.ts"

/** A request with a Host of our choosing (fetch won't send one). */
const get = (server: TestServer, path: string, headers: Record<string, string>) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    request({ host: "127.0.0.1", port: server.port, path, headers }, (res) => {
      let body = ""
      res.setEncoding("utf8").on("data", (d) => (body += d)).on("end", () => resolve({ status: res.statusCode!, body }))
    }).on("error", reject).end()
  })

test("a stranger's domain pointed at the server gets a plain 404, never the writer app", async () => {
  const server = await TestServer.start({ PUBLIC_URL: "https://write.example.com", BLOG_DOMAIN: "blogs.example" })
  try {
    for (const path of ["/", "/index.html", "/sw.js", "/anything", "/api/status", "/api/nope", "/mcp"]) {
      expect(await get(server, path, { host: "amy.com" }), path).toEqual({ status: 404, body: "Nothing is served at this address." })
    }
    expect((await get(server, "/healthz", { host: "amy.com" })).status).toBe(200)
    for (const host of ["write.example.com", `127.0.0.1:${server.port}`, `[::1]:${server.port}`, "pocketpress:8080"]) {
      const app = await get(server, "/", { host })
      expect(app.status, host).toBe(200)
      expect(app.body, host).toContain('<div id="root">')
    }
    expect(server.log).toContain("The app answers at write.example.com (from PUBLIC_URL)")
  } finally {
    await server.stop()
  }
})
