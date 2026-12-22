// Preloaded into a test server (`node --import`): answers Postmark's API in process, so no test
// reaches the real one. Each message is appended to the file named by FAKE_POSTMARK_OUTBOX.
import { appendFileSync } from "node:fs"

const real = globalThis.fetch
globalThis.fetch = async (input, init) => {
  if (new URL(input instanceof Request ? input.url : input).hostname !== "api.postmarkapp.com") return real(input, init)
  appendFileSync(process.env.FAKE_POSTMARK_OUTBOX, `${init.body}\n`)
  return Response.json({ ErrorCode: 0, Message: "OK" })
}
