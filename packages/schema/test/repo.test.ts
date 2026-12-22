import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

/** Rules from AGENTS.md that no compiler checks. */
const root = fileURLToPath(new URL("../../..", import.meta.url))
const read = (path: string) => readFileSync(join(root, path), "utf8")
const sources = (dir: string): Array<string> =>
  readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) =>
    e.name === "node_modules" || e.name === "dist" ? []
    : e.isDirectory() ? sources(`${dir}/${e.name}`)
    : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []
  )
const code = [...sources("packages"), ...sources("apps")]

describe("repo rules", () => {
  it("browser code never calls crypto.randomUUID, which is missing over plain http on a LAN", () => {
    const browser = code.filter((f) => /^(apps\/writer|packages\/[^/]+)\/src\//.test(f))
    expect(browser.length).toBeGreaterThan(50)
    expect(browser.filter((f) => /\brandomUUID\s*\(/.test(read(f)))).toEqual([])
  })

  it("packages are imported by name, not by deep path", () => {
    const deep = code.flatMap((f) => [...read(f).matchAll(/from "(@pocketpress\/[a-z]+\/[^"]+)"/g)].map((m) => m[1]!))
    expect(deep.filter((p) => p !== "@pocketpress/editor/ids")).toEqual([])
  })

  it("every file AGENTS.md's repo map and links point at exists", () => {
    const text = read("AGENTS.md")
    const map = text.slice(text.indexOf("## Repo map"), text.indexOf("## Commands"))
    const links = [...text.matchAll(/\]\((?!http)([^)#]+)\)/g)].map((m) => m[1]!)
    const paths = [...map.matchAll(/^\| ([^|]+) \|/gm)].flatMap((m) => [...m[1]!.matchAll(/`([^`]+)`/g)].map((p) => p[1]!)).filter((p) => p.includes("/"))
    expect(paths.length).toBeGreaterThan(10)
    expect([...links, ...paths].filter((p) => !existsSync(join(root, p)))).toEqual([])
  })
})
