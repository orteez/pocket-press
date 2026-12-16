import type { TestServer } from "../e2e/server.ts"

export const POSTS = 300
export const FRAGMENTS = 100
export const LONG_BLOCKS = 300
export const LONG_TITLE = "The very long post"

const t = "2026-12-01T09:00:00.000Z"
const words = "slow morning coffee window kettle quiet light draft sentence margin pencil walk notes river bread paper"
  .split(" ")
const sentence = (n: number, len: number) =>
  Array.from({ length: len }, (_, i) => words[(n * 7 + i * 3) % words.length]).join(" ")

const block = (id: string, text: string) => ({
  id, type: "paragraph", rev: 1, activeId: `v_${id}`,
  variants: [{ id: `v_${id}`, content: [{ text }], source: "human", createdAt: t }]
})

/**
 * Fill the test server with a writer's larger library, through the real HTTP API (so the phone
 * pulls it through the real sync path): POSTS short posts, FRAGMENTS inbox notes, and one post of
 * LONG_BLOCKS paragraphs. Returns once the server holds everything.
 */
export const seedLibrary = async (server: TestServer, cookie: string) => {
  const headers = { cookie, "content-type": "application/json" }
  const put = (path: string, method: string, body: unknown) =>
    server.api(path, { method, headers, body: JSON.stringify(body) }).then((r) => {
      if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`)
    })
  const post = (n: number, title: string, count: number, len: number) => {
    const ids = Array.from({ length: count }, (_, i) => `b${n}_${i}`)
    return put(`/posts/p_perf${n}/sync`, "POST", {
      title, order: ids,
      ops: ids.map((id, i) => ({ opId: `op_${n}_${i}`, blockId: id, baseRev: 0, block: block(id, sentence(n + i, len)) }))
    })
  }
  const jobs: Array<() => Promise<void>> = [
    ...Array.from({ length: POSTS }, (_, i) => () => post(i + 1, `Post ${i + 1}: ${sentence(i, 4)}`, 3, 30)),
    ...Array.from({ length: FRAGMENTS }, (_, i) => () =>
      put(`/fragments/f_perf${i}`, "PUT", { text: sentence(i, 12), createdAt: t, updatedAt: t, usedIn: null })),
    () => post(0, LONG_TITLE, LONG_BLOCKS, 40)
  ]
  for (let i = 0; i < jobs.length; i += 10) await Promise.all(jobs.slice(i, i + 10).map((j) => j()))
}
