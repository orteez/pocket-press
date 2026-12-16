import { enabledProviders } from "./oauth.ts"
import { CurrentUser, HandleReserved, isValidHandle, NotAdmin, PocketPressApi, PostNotFound, type BlogSettings } from "@pocketpress/schema"
import { Effect, Layer, Option } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Accounts } from "./Accounts.ts"
import { SecurityMiddleware } from "./security.ts"
import { SignUps } from "./signups.ts"
import { BlogAddress } from "./blog.ts"
import { HttpServerRequest } from "effect/http"
import { AuthenticationLive, AuthHandlers } from "./auth.ts"
import { FragmentStore } from "./FragmentStore.ts"
import { PostStore } from "./PostStore.ts"
import { Publishing, type PublicationRecord, type SeriesRecord } from "./Publishing.ts"

const startedAt = new Date().toISOString()

const SystemHandlers = HttpApiBuilder.group(
  PocketPressApi,
  "system",
  Effect.fn(function* (handlers) {
    const store = yield* PostStore
    const signUps = yield* SignUps
    return handlers.handleAll({
      status: () => enabledProviders.pipe(Effect.map((signIn) => ({ storage: store.kind, startedAt, signIn, signUps: signUps.mode })))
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

const SettingsHandlers = HttpApiBuilder.group(
  PocketPressApi,
  "settings",
  Effect.fn(function* (handlers) {
    const accounts = yield* Accounts
    const user = Effect.gen(function* () { return yield* CurrentUser })
    return handlers.handleAll({
      get: () => Effect.flatMap(user, accounts.settings),
      update: ({ payload }) => Effect.flatMap(user, (u) => accounts.updateSettings(u, payload))
    })
  })
)

const AdminHandlers = HttpApiBuilder.group(
  PocketPressApi,
  "admin",
  Effect.fn(function* (handlers) {
    const accounts = yield* Accounts
    const signUps = yield* SignUps
    /** The signed-in user, if they're an admin. */
    const admin = Effect.gen(function* () {
      const user = yield* CurrentUser
      if (!signUps.isAdmin(user.email)) return yield* new NotAdmin({ message: "Only an admin can do that." })
      return user
    })
    return handlers.handleAll({
      access: () => Effect.map(Effect.gen(function* () { return yield* CurrentUser }), (u) => ({ admin: signUps.isAdmin(u.email) })),
      listInvites: () => Effect.andThen(admin, accounts.listInvites),
      createInvite: ({ payload }) => Effect.flatMap(admin, (u) => accounts.createInvite(u, payload.email)),
      revokeInvite: ({ params }) => Effect.andThen(admin, accounts.revokeInvite(params.inviteId))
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
    const signUps = yield* SignUps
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
    const withSeriesInfo = Effect.fnUntraced(function* (userId: string, s: SeriesRecord) {
      const blog = yield* publishing.getBlog(userId)
      const request = yield* HttpServerRequest.HttpServerRequest
      const base = Option.match(blog, { onNone: () => "", onSome: (b) => address.urlFor(b.handle, request) })
      const live = yield* publishing.listLive(userId)
      return { ...s, url: `${base}/series/${encodeURIComponent(s.slug)}`, postCount: live.filter((p) => p.publication.seriesId === s.seriesId).length }
    })
    return handlers.handleAll({
      getBlog: () =>
        Effect.gen(function* () {
          const blog = yield* publishing.getBlog(yield* owner)
          return Option.isSome(blog) ? yield* withUrl(blog.value) : null
        }),
      saveBlog: ({ payload }) =>
        Effect.gen(function* () {
          const user = yield* CurrentUser
          const admin = signUps.isAdmin(user.email)
          // The blog you already have keeps working if a name is reserved later; only changes are checked.
          const current = yield* publishing.getBlog(user.userId)
          const keeping = Option.isSome(current) && current.value.handle === payload.handle
          if (!keeping && (!isValidHandle(payload.handle, { admin }) || payload.handle === address.appHandle)) {
            return yield* new HandleReserved({ handle: payload.handle, official: admin ? false : isValidHandle(payload.handle, { admin: true }) })
          }
          return yield* withUrl(yield* publishing.saveBlog(user.userId, payload))
        }),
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
      listSeries: () =>
        Effect.gen(function* () {
          const o = yield* owner
          return yield* Effect.forEach(yield* publishing.listSeries(o), (s) => withSeriesInfo(o, s))
        }),
      createSeries: ({ payload }) =>
        Effect.gen(function* () {
          const o = yield* owner
          return yield* withSeriesInfo(o, yield* publishing.createSeries(o, payload))
        }),
      saveSeries: ({ params, payload }) =>
        Effect.gen(function* () {
          const o = yield* owner
          return yield* withSeriesInfo(o, yield* publishing.saveSeries(o, params.seriesId, payload))
        }),
      deleteSeries: ({ params }) => Effect.flatMap(owner, (o) => publishing.deleteSeries(o, params.seriesId)),
      unpublish: ({ params }) => Effect.flatMap(owner, (o) => publishing.unpublish(o, params.postId))
    })
  })
)

/** All API routes. Needs a PostStore, FragmentStore, Publishing, BlogAddress, Accounts and a Mailer. */
export const ApiRoutes = Layer.mergeAll(
  HttpApiBuilder.layer(PocketPressApi).pipe(
    Layer.provide([SystemHandlers, AuthHandlers, TokensHandlers, SettingsHandlers, AdminHandlers, PostsHandlers, FragmentsHandlers, PublishingHandlers]),
    Layer.provide(AuthenticationLive)
  ),
  SecurityMiddleware
)

