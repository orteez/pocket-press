import { execSync } from "node:child_process"
import { fileURLToPath } from "node:url"

/** Tests run against the production build of the writer. Set E2E_SKIP_BUILD=1 to reuse the last one. */
export default function globalSetup() {
  if (process.env.E2E_SKIP_BUILD) return
  execSync("pnpm --filter @pocketpress/writer build", { cwd: fileURLToPath(new URL("..", import.meta.url)), stdio: "inherit" })
}
