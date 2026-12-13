import { CurrentUser, PocketPressApi, PostNotFound, type BlogSettings } from "@pocketpress/schema"
import { Effect, Layer, Option } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Accounts } from "./Accounts.ts"
import { BlogAddress } from "./blog.ts"
import { HttpServerRequest } from "effect/http"
import { AuthenticationLive, AuthHandlers } from "./auth.ts"
import { FragmentStore } from "./FragmentStore.ts"
import { PostStore } from "./PostStore.ts"
import { Publishing, type PublicationRecord } from "./Publishing.ts"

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
    const publishing = yield* Publishing
    const owner = Effect.gen(function* () { return (yield* CurrentUser).userId })
    return handlers.handleAll({
      list: () => Effect.flatMap(owner, store.list),
      // A deleted post also leaves the blog.
      remove: ({ params }) => Effect.flatMap(owner, (o) => Effect.andThen(publishing.forget(o, params.postId), store.remove(o, params.postId))),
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

const PublishingHandlers = HttpApiBuilder.group(
  PocketPressApi,
  "publishing",
  Effect.fn(function* (handlers) {
    const store = yield* PostStore
    const publishing = yield* Publishing
    const address = yield* BlogAddress
    const owner = Effect.gen(function* () { return (yield* CurrentUser).userId })
    const withUrl = Effect.fnUntraced(function* (blog: BlogSettings) {
      const request = yield* HttpServerRequest.HttpServerRequest
      return { ...blog, url: address.urlFor(blog.handle, request) }
    })
    const publicationUrl = Effect.fnUntraced(function* (userId: string, p: PublicationRecord) {
      const blog = yield* publishing.getBlog(userId)
      const request = yield* HttpServerRequest.HttpServerRequest
      const base = Option.match(blog, { onNone: () => "", onSome: (b) => address.urlFor(b.handle, request) })
      return { ...p, url: `${base}/${encodeURIComponent(p.slug)}` }
    })
    return handlers.handleAll({
      getBlog: () =>
        Effect.gen(function* () {
          const blog = yield* publishing.getBlog(yield* owner)
          return Option.isSome(blog) ? yield* withUrl(blog.value) : null
        }),
      saveBlog: ({ payload }) => Effect.flatMap(owner, (o) => publishing.saveBlog(o, payload)).pipe(Effect.flatMap(withUrl)),
      listPublished: () =>
        Effect.gen(function* () {
          const o = yield* owner
          const live = yield* publishing.listLive(o)
          return yield* Effect.forEach(live, (p) => publicationUrl(o, p.publication))
        }),
      publish: ({ params, payload }) =>
        Effect.gen(function* () {
          const o = yield* owner
          const draft = yield* store.get(o, params.postId)
          if (Option.isNone(draft)) return yield* new PostNotFound({ postId: params.postId })
          const published = yield* publishing.publish(o, draft.value, payload)
          return yield* publicationUrl(o, published)
        }),
      unpublish: ({ params }) => Effect.flatMap(owner, (o) => publishing.unpublish(o, params.postId))
    })
  })
)

/** All API routes. Needs a PostStore, FragmentStore, Publishing, BlogAddress, Accounts and a Mailer. */
export const ApiRoutes = HttpApiBuilder.layer(PocketPressApi).pipe(
  Layer.provide([SystemHandlers, AuthHandlers, TokensHandlers, PostsHandlers, FragmentsHandlers, PublishingHandlers]),
  Layer.provide(AuthenticationLive)
)

