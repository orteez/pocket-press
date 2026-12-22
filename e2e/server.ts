import { type ChildProcess, spawn } from "node:child_process"
import { createServer } from "node:net"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("..", import.meta.url))

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer()
    s.once("error", reject)
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number }
      s.close(() => resolve(port))
    })
  })

/**
 * The production server (API + built writer) on its own port with its own in-memory store,
 * so every test starts from an empty server and can restart it.
 */
export class TestServer {
  private proc: ChildProcess | null = null
  log = ""
  private constructor(readonly port: number, private readonly env: Record<string, string>) {}

  get url() {
    return `http://127.0.0.1:${this.port}`
  }

  static async start(env: Record<string, string> = {}) {
    const server = new TestServer(await freePort(), env)
    await server.boot()
    return server
  }

  private async boot() {
    // "$URL" in a value stands for this server's own address (only known once the port is picked).
    const own = Object.fromEntries(Object.entries(this.env).map(([k, v]) => [k, v.replaceAll("$URL", this.url)]))
    // Never inherit a database, an email service or an AI key from the shell: tests only touch one when
    // they ask for it, and never make a paid call.
    const secret = /^(DATABASE_URL|MAIL_FROM|IMAGES_URL)$|^(ANTHROPIC|AI|POSTMARK|R2)_/
    const inherited = Object.fromEntries(Object.entries(process.env).filter(([k]) => !secret.test(k)))
    const env: Record<string, string | undefined> = { ...inherited, ...own, PORT: String(this.port), WRITER_DIST: `${root}apps/writer/dist` }
    const proc = spawn(process.execPath, ["apps/api/src/main.ts"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] })
    proc.stdout!.on("data", (d) => (this.log += d))
    proc.stderr!.on("data", (d) => (this.log += d))
    this.proc = proc
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline) {
      if (proc.exitCode !== null) throw new Error(`server exited early:\n${this.log}`)
      try {
        if ((await fetch(`${this.url}/api/status`)).ok) return
      } catch {
        // not listening yet
      }
      await new Promise((r) => setTimeout(r, 50))
    }
    throw new Error(`server did not start:\n${this.log}`)
  }

  async stop() {
    const proc = this.proc
    if (!proc || proc.exitCode !== null) return
    await new Promise<void>((resolve) => {
      proc.once("exit", () => resolve())
      proc.kill("SIGTERM")
    })
    this.proc = null
  }

  /** Stop and start again on the same port: the in-memory store is wiped. */
  async restart() {
    await this.stop()
    await this.boot()
  }

  async api<T = unknown>(path: string, init?: RequestInit): Promise<{ status: number; body: T }> {
    const res = await fetch(`${this.url}/api${path}`, init)
    const text = await res.text()
    return { status: res.status, body: (text ? JSON.parse(text) : undefined) as T }
  }
}
