import { PocketPressApi, PostNotFound } from "@pocketpress/schema"
import { Effect, Layer, Option } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { PostStore } from "./PostStore.ts"

const startedAt = new Date().toISOString()

const SystemHandlers = HttpApiBuilder.group(
  PocketPressApi,
  "system",
  Effect.fn(function* (handlers) {
    const store = yield* PostStore
    return handlers.handleAll({
      status: () => Effect.succeed({ storage: store.kind, startedAt })
    })
  })
)

const PostsHandlers = HttpApiBuilder.group(
  PocketPressApi,
  "posts",
  Effect.fn(function* (handlers) {
    const store = yield* PostStore
    return handlers.handleAll({
      list: () => store.list,
      remove: ({ params }) => store.remove(params.postId),
      get: ({ params }) =>
        store.get(params.postId).pipe(
          Effect.flatMap(Option.match({
            onNone: () => Effect.fail(new PostNotFound({ postId: params.postId })),
            onSome: Effect.succeed
          }))
        ),
      sync: ({ params, payload }) => store.sync(params.postId, payload)
    })
  })
)

/** All API routes. Needs a PostStore. */
export const ApiRoutes = HttpApiBuilder.layer(PocketPressApi).pipe(
  Layer.provide([SystemHandlers, PostsHandlers])
)
