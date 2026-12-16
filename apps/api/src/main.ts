import { NodeHttpServer, NodeRuntime, NodeServices } from "@effect/platform-node"
import { Config, Effect, Layer, Option } from "effect"
import { HttpMiddleware, HttpRouter, HttpServerResponse, HttpStaticServer } from "effect/http"
import { createServer } from "node:http"
import { fileURLToPath } from "node:url"
import { ApiRoutes } from "./handlers.ts"
import { BlogAddress, BlogRoutes } from "./blog.ts"
import { StoresFromEnv } from "./stores.ts"
import { Mailer } from "./Mailer.ts"
import { OAuthRoutes } from "./oauth.ts"
import { McpRoutes } from "./mcp.ts"
import { LegalRoutes } from "./legal.ts"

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
      // A browser opening an unknown /api or /mcp address gets a JSON 404, not the app.
      NotFoundJson,
      // Vite fingerprints everything under /assets, so it can be cached for good.
      HttpStaticServer.layer({ root: `${root}/assets`, prefix: "/assets", cacheControl: "public, max-age=31536000, immutable" }),
      // Everything else falls back to index.html, which must never be cached stale.
      HttpStaticServer.layer({ root, spa: true, cacheControl: "no-cache" })
    )
  })
)

/** Anything under /api or /mcp that no route claimed: JSON 404, never the single-page app. */
const NotFoundJson = Layer.mergeAll(
  HttpRouter.add("*", "/api/*", Effect.succeed(HttpServerResponse.jsonUnsafe({ error: "not_found" }, { status: 404 }))),
  HttpRouter.add("*", "/mcp/*", Effect.succeed(HttpServerResponse.jsonUnsafe({ error: "not_found" }, { status: 404 })))
)

/** Compress the app's own text files (the writer's script is ~475 KB); never JSON, which carries sessions and tokens. */
const compressible = (type: string) => /^(text\/html|text\/css|(text|application)\/javascript|image\/svg\+xml|application\/manifest\+json)\b/.test(type)

/**
 * Slow clients (a header or body dripped a byte at a time) hold a connection for as long as the server
 * lets them. Headers must arrive in 15 s, a whole request in 2 minutes (a large post on a bad
 * connection still fits), idle keep-alive sockets close after 5 s, and the server stops accepting
 * connections beyond MAX_CONNECTIONS (default 4096) rather than running out of file descriptors.
 */
const hardened = <S extends import("node:http").Server>(server: S): S => {
  server.headersTimeout = 15_000
  server.requestTimeout = 120_000
  server.keepAliveTimeout = 5_000
  server.maxConnections = Number(process.env.MAX_CONNECTIONS) || 4096
  return server
}

const port = Config.Port("PORT").pipe(Config.withDefault(8787))

const Server = Layer.unwrap(
  Effect.map(port, (port) =>
    HttpRouter.serve(Layer.mergeAll(ApiRoutes, OAuthRoutes, McpRoutes, BlogRoutes, LegalRoutes, StaticRoutes), {
      middleware: HttpMiddleware.compression({ compressible })
    }).pipe(
      Layer.provide([StoresFromEnv, BlogAddress.layer, Mailer.layerFromEnv]),
      Layer.provide(NodeHttpServer.layer(() => hardened(createServer()), { port, host: "0.0.0.0" })),
      Layer.provide(NodeServices.layer)
    )
  )
)

Layer.launch(Server).pipe(NodeRuntime.runMain)
