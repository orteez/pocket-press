import { NodeHttpServer, NodeRuntime, NodeServices } from "@effect/platform-node"
import { Config, Effect, Layer, Option } from "effect"
import { HttpRouter, HttpStaticServer } from "effect/http"
import { createServer } from "node:http"
import { fileURLToPath } from "node:url"
import { ApiRoutes } from "./handlers.ts"
import { BlogAddress, BlogRoutes } from "./blog.ts"
import { Publishing } from "./Publishing.ts"
import { Accounts } from "./Accounts.ts"
import { Mailer } from "./Mailer.ts"
import { OAuthRoutes } from "./oauth.ts"
import { McpRoutes } from "./mcp.ts"
import { FragmentStore } from "./FragmentStore.ts"
import { PostStore } from "./PostStore.ts"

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
      // Vite fingerprints everything under /assets, so it can be cached for good.
      HttpStaticServer.layer({ root: `${root}/assets`, prefix: "/assets", cacheControl: "public, max-age=31536000, immutable" }),
      // Everything else falls back to index.html, which must never be cached stale.
      HttpStaticServer.layer({ root, spa: true, cacheControl: "no-cache" })
    )
  })
)

const port = Config.Port("PORT").pipe(Config.withDefault(8787))

const Server = Layer.unwrap(
  Effect.map(port, (port) =>
    HttpRouter.serve(Layer.mergeAll(ApiRoutes, OAuthRoutes, McpRoutes, BlogRoutes, StaticRoutes)).pipe(
      Layer.provide([PostStore.layerFromEnv, FragmentStore.layerMemory, Publishing.layerMemory, BlogAddress.layer, Accounts.layerMemory, Mailer.layerFromEnv]),
      Layer.provide(NodeHttpServer.layer(createServer, { port, host: "0.0.0.0" })),
      Layer.provide(NodeServices.layer)
    )
  )
)

Layer.launch(Server).pipe(NodeRuntime.runMain)
