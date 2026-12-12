import { CurrentUser, PocketPressApi, PostNotFound } from "@pocketpress/schema"
import { Effect, Layer, Option } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { AuthenticationLive, AuthHandlers } from "./auth.ts"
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
    const owner = Effect.gen(function* () { return (yield* CurrentUser).userId })
    return handlers.handleAll({
      list: () => Effect.flatMap(owner, store.list),
      remove: ({ params }) => Effect.flatMap(owner, (o) => store.remove(o, params.postId)),
      get: ({ params }) =>
        Effect.flatMap(owner, (o) => store.get(o, params.postId)).pipe(
          Effect.flatMap(Option.match({
            onNone: () => Effect.fail(new PostNotFound({ postId: params.postId })),
            onSome: Effect.succeed
          }))
        ),
      sync: ({ params, payload }) => Effect.flatMap(owner, (o) => store.sync(o, params.postId, payload))
    })
  })
)

/** All API routes. Needs a PostStore, Accounts and a Mailer. */
export const ApiRoutes = HttpApiBuilder.layer(PocketPressApi).pipe(
  Layer.provide([SystemHandlers, AuthHandlers, PostsHandlers]),
  Layer.provide(AuthenticationLive)
)

