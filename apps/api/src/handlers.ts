import { CurrentUser, PocketPressApi, PostNotFound } from "@pocketpress/schema"
import { Effect, Layer, Option } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Accounts } from "./Accounts.ts"
import { AuthenticationLive, AuthHandlers } from "./auth.ts"
import { FragmentStore } from "./FragmentStore.ts"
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

const FragmentsHandlers = HttpApiBuilder.group(
  PocketPressApi,
  "fragments",
  Effect.fn(function* (handlers) {
    const store = yield* FragmentStore
    const owner = Effect.gen(function* () { return (yield* CurrentUser).userId })
    return handlers.handleAll({
      list: () => Effect.flatMap(owner, store.list),
      save: ({ params, payload }) => Effect.flatMap(owner, (o) => store.save(o, params.fragmentId, payload)),
      remove: ({ params }) => Effect.flatMap(owner, (o) => store.remove(o, params.fragmentId))
    })
  })
)

const TokensHandlers = HttpApiBuilder.group(
  PocketPressApi,
  "tokens",
  Effect.fn(function* (handlers) {
    const accounts = yield* Accounts
    const user = Effect.gen(function* () { return yield* CurrentUser })
    return handlers.handleAll({
      list: () => Effect.flatMap(user, accounts.listAccessTokens),
      create: ({ payload }) => Effect.flatMap(user, (u) => accounts.createAccessToken(u, payload.name)),
      revoke: ({ params }) => Effect.flatMap(user, (u) => accounts.revokeAccessToken(u, params.tokenId))
    })
  })
)

/** All API routes. Needs a PostStore, FragmentStore, Accounts and a Mailer. */
export const ApiRoutes = HttpApiBuilder.layer(PocketPressApi).pipe(
  Layer.provide([SystemHandlers, AuthHandlers, TokensHandlers, PostsHandlers, FragmentsHandlers]),
  Layer.provide(AuthenticationLive)
)

