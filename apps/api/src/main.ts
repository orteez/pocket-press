import { NodeHttpServer, NodeRuntime, NodeServices } from "@effect/platform-node"
import { Config, Effect, Layer, Option } from "effect"
import { HttpMiddleware, HttpRouter, HttpServerResponse, HttpStaticServer } from "effect/http"
import { createServer } from "node:http"
import { fileURLToPath } from "node:url"
import { ApiRoutes } from "./handlers.ts"
import { BlogAddress, BlogRoutes } from "./blog.ts"
import { StoresFromEnv } from "./stores.ts"
import { ImageFileRoutes } from "./imageRoutes.ts"
import { Mailer } from "./Mailer.ts"
import { OAuthRoutes } from "./oauth.ts"
import { McpRoutes } from "./mcp.ts"
import { McpOAuthRoutes } from "./mcpOAuth.ts"
import { LegalRoutes } from "./legal.ts"
import { HealthRoutes } from "./health.ts"
import { PostmarkWebhookRoutes } from "./postmarkWebhook.ts"
import { SubscribeRoutes } from "./subscribe.ts"
import { watchEventLoop } from "./overload.ts"

/**
 * One process serves the API under /api and, when the writer has been built, the writer app
 * itself (same origin, so no CORS). In development Vite serves the writer and proxies /api here.
 */
const StaticRoutes = Layer.unwrap(
  Effect.gen(function* () {
    const dir = yield* Config.option(Config.String("WRITER_DIST"))
    const root = Option.getOrElse(dir, () => fileURLToPath(new URL("../../writer/dist", import.meta.url)))
    const exists = yield* Effect.promise(() => import("node:fs").then((fs) => fs.existsSync(root)))
    if (!exists) {
      yield* Effect.logInfo(`No writer build at ${root}: serving the API only`)
      return Layer.empty
    }
    return Layer.mergeAll(
      // A browser (or an assistant looking for metadata) opening an unknown address of ours gets a JSON 404, not the app.
      NotFoundJson,
      // Vite fingerprints everything under /assets, so it can be cached for good.
      HttpStaticServer.layer({ root: `${root}/assets`, prefix: "/assets", cacheControl: "public, max-age=31536000, immutable" }),
      // Everything else falls back to index.html, which must never be cached stale.
      HttpStaticServer.layer({ root, spa: true, cacheControl: "no-cache" })
    )
  })
)

/** Anything under these that no route claimed: JSON 404, never the single-page app. */
const NotFoundJson = Layer.mergeAll(
  HttpRouter.add("*", "/api/*", Effect.succeed(HttpServerResponse.jsonUnsafe({ error: "not_found" }, { status: 404 }))),
  HttpRouter.add("*", "/mcp/*", Effect.succeed(HttpServerResponse.jsonUnsafe({ error: "not_found" }, { status: 404 }))),
  HttpRouter.add("*", "/oauth/*", Effect.succeed(HttpServerResponse.jsonUnsafe({ error: "not_found" }, { status: 404 }))),
  HttpRouter.add("*", "/.well-known/*", Effect.succeed(HttpServerResponse.jsonUnsafe({ error: "not_found" }, { status: 404 })))
)

/** Compress the app's own text files (the writer's script is ~475 KB); never JSON, which carries sessions and tokens. */
const compressible = (type: string) => /^(text\/html|text\/css|(text|application)\/javascript|image\/svg\+xml|application\/manifest\+json)\b/.test(type)

/**
 * Node's HTTP server with limits that keep one slow or hostile client from holding resources.
 * An honest browser sends its headers at once and a request body in seconds, so these are generous.
 */
const makeServer = () => {
  const server = createServer({
    headersTimeout: 15_000, // slowloris: the whole header block must arrive within 15 s (Node's default is 60)
    requestTimeout: 120_000, // headers + body (an 8 MiB sync on a poor mobile link still fits)
    keepAliveTimeout: 5_000,
    maxHeaderSize: 16 * 1024,
    connectionsCheckingInterval: 5_000
  })
  server.maxHeadersCount = 100
  server.maxRequestsPerSocket = 1000 // a socket can't be held open for ever by an endless stream of requests
  server.maxConnections = Number(process.env.MAX_CONNECTIONS) || 2000 // beyond this, new sockets are refused at accept
  // On shutdown, close connections as soon as they go idle (a kept-alive browser connection would otherwise hold the drain open until its timeout).
  // Sockets that never sent a request don't count as idle to Node: give in-flight requests 8 s, then cut whatever is left.
  process.once("SIGTERM", () => {
    setInterval(() => server.closeIdleConnections(), 200).unref()
    setTimeout(() => server.closeAllConnections(), 8_000).unref()
  })
  return server
}

/** So that an owner who set PUBLIC_URL wrong, and now gets a 404, finds out why. */
const HostNotice = Layer.effectDiscard(
  Effect.gen(function* () {
    const { appHost } = yield* BlogAddress
    if (appHost !== undefined) yield* Effect.logInfo(`The app answers at ${appHost} (from PUBLIC_URL) and on private addresses. Other hosts that aren't blogs get a 404.`)
  })
)

const port = Config.Port("PORT").pipe(Config.withDefault(8787))

const Server = Layer.unwrap(
  Effect.map(port, (port) =>
    HttpRouter.serve(Layer.mergeAll(HealthRoutes, ApiRoutes, OAuthRoutes, PostmarkWebhookRoutes, McpRoutes, McpOAuthRoutes, ImageFileRoutes, BlogRoutes, SubscribeRoutes, LegalRoutes, StaticRoutes, HostNotice), {
      middleware: HttpMiddleware.compression({ compressible })
    }).pipe(
      Layer.provide([StoresFromEnv, BlogAddress.layer, Mailer.layerFromEnv]),
      Layer.provide(NodeHttpServer.layer(() => makeServer(), { port, host: "0.0.0.0", gracefulShutdownTimeout: "15 seconds" })),
      Layer.provide(NodeServices.layer)
    )
  )
)

// One bad request must never take the server down. A rejection nobody awaited is logged and ignored; an
// exception that escaped everything leaves the process in an unknown state, so log it and exit: the host restarts it.
process.on("unhandledRejection", (reason) => console.error(JSON.stringify({ level: "error", msg: "unhandled rejection", reason: String(reason) })))
process.on("uncaughtException", (err) => {
  console.error(JSON.stringify({ level: "fatal", msg: "uncaught exception", error: String(err?.stack ?? err) }))
  process.exit(1)
})
// Draining on SIGTERM is done by the server layer (in-flight requests finish, then the pool closes); if that
// ever hangs, don't hold up the deploy.
process.once("SIGTERM", () => setTimeout(() => process.exit(1), 25_000).unref())
watchEventLoop()

Layer.launch(Server).pipe(NodeRuntime.runMain)
