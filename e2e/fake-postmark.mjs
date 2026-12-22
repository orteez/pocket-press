// Preloaded into a test server (`node --import`): answers Postmark's API in process, so no test
// reaches the real one. Each message is appended to the file named by FAKE_POSTMARK_OUTBOX.
// While `<outbox>.down` exists, Postmark is having an outage.
import { appendFileSync, existsSync } from "node:fs"

const real = globalThis.fetch
globalThis.fetch = async (input, init) => {
  if (new URL(input instanceof Request ? input.url : input).hostname !== "api.postmarkapp.com") return real(input, init)
  if (existsSync(`${process.env.FAKE_POSTMARK_OUTBOX}.down`)) return Response.json({ ErrorCode: 101, Message: "down" }, { status: 500 })
  appendFileSync(process.env.FAKE_POSTMARK_OUTBOX, `${init.body}\n`)
  return Response.json({ ErrorCode: 0, Message: "OK" })
}
