import { enabledProviders } from "./oauth.ts"
import { CurrentUser, type AccessToken, type User, GHOST_MINUTES, GhostRefused, HandleReserved, SlowDown, isValidHandle, NEW_ACCOUNT_POSTS_PER_DAY, NoSuchBlog, NotAdmin, NotOwner, PocketPressApi, VIEW_DAYS_KEPT, PostNotFound, PublishRefused, imageIdOf, MAX_IMAGES_PER_POST, WrongConfirmation, type BlogSettings, type PostDraft } from "@pocketpress/schema"
import { Config, Effect, Layer, Option } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Accounts } from "./Accounts.ts"
import { Ai } from "./Ai.ts"
import { AiHandlers, monthOf } from "./aiHandlers.ts"
import { AiStore } from "./AiStore.ts"
import { SecurityMiddleware } from "./security.ts"
import { SignUps } from "./signups.ts"
import { BlogAddress } from "./blog.ts"
import { HttpServerRequest } from "effect/http"
import { makeAccountMail } from "./accountMail.ts"
import { AuthenticationLive, AuthHandlers, parseAllowlist, setSessionCookie } from "./auth.ts"
import { CONNECTION_ID, type Connection } from "./Connections.ts"
import { Mailer } from "./Mailer.ts"
import { MailStore } from "./MailStore.ts"
import { FragmentStore } from "./FragmentStore.ts"
import { ImageFiles } from "./ImageFiles.ts"
import { ImagesHandlers, purgeImages } from "./imageHandlers.ts"
import { ImageStore } from "./ImageStore.ts"
import { Moderation } from "./Moderation.ts"
import { makeRelyingParty, PasskeysHandlers } from "./passkeys.ts"
import { PostStore } from "./PostStore.ts"
import { exportLimiter, publishLimiter } from "./rateLimit.ts"
import { isNewAccount, postProblem, textProblem } from "./spam.ts"
import { Publishing, type PublicationRecord, type SeriesRecord } from "./Publishing.ts"
import { DevHandlers, DevTools } from "./dev.ts"
import { Subscribers } from "./Subscribers.ts"
import { firstDay, ViewCounter } from "./Views.ts"
import { StatsHandlers } from "./statsHandlers.ts"

const startedAt = new Date().toISOString()

const SystemHandlers = HttpApiBuilder.group(
  PocketPressApi,
  "system",
  Effect.fn(function* (handlers) {
    const store = yield* PostStore
    const signUps = yield* SignUps
    const { enabled: devTools } = yield* DevTools
    const { enabled: ai } = yield* Ai
    const relyingParty = yield* makeRelyingParty
    const mailer = yield* Mailer
    const imageFiles = yield* ImageFiles
    const images = imageFiles.enabled ? imageFiles.publicBase ?? "/i" : undefined
    return handlers.handleAll({
      status: () =>
        Effect.all([enabledProviders, relyingParty, mailer.failing]).pipe(
          Effect.map(([signIn, rp, emailFailing]) => ({ storage: store.kind, startedAt, signIn, signUps: signUps.mode, passkeys: rp !== undefined, devTools, ai, ...(images ? { images } : {}), ...(emailFailing ? { emailFailing } : {}) }))
        )
    })
  })
)

const PostsHandlers = HttpApiBuilder.group(
  PocketPressApi,
  "posts",
  Effect.fn(function* (handlers) {
    const store = yield* PostStore
    const publishing = yield* Publishing
    const views = yield* ViewCounter
    const owner = Effect.gen(function* () { return (yield* CurrentUser).userId })
    return handlers.handleAll({
      list: () => Effect.flatMap(owner, store.list),
      // A deleted post also leaves the blog, and its reader counts go with it.
      remove: ({ params }) => Effect.flatMap(owner, (o) => publishing.forget(o, params.postId).pipe(
        Effect.andThen(views.forgetPost(o, params.postId)), Effect.andThen(store.remove(o, params.postId))
      )),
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

const connectedApp = (c: Connection): AccessToken => ({
  tokenId: c.connectionId, name: c.name, createdAt: c.createdAt, ...(c.lastUsedAt ? { lastUsedAt: c.lastUsedAt } : {}),
  app: { host: new URL(c.clientId).hostname, suggests: c.scopes.includes("suggest") }
})

const TokensHandlers = HttpApiBuilder.group(
  PocketPressApi,
  "tokens",
  Effect.fn(function* (handlers) {
    const accounts = yield* Accounts
    const user = Effect.gen(function* () { return yield* CurrentUser })
    return handlers.handleAll({
      list: () =>
        Effect.flatMap(user, (u) => Effect.all([accounts.listAccessTokens(u), accounts.connections.list(u)])).pipe(
          Effect.map(([tokens, apps]) => [...tokens, ...apps.map(connectedApp)].sort((a, b) => b.createdAt.localeCompare(a.createdAt)))
        ),
      create: ({ payload }) => Effect.flatMap(user, (u) => accounts.createAccessToken(u, payload.name)),
      revoke: ({ params }) =>
        Effect.flatMap(user, (u) => CONNECTION_ID.test(params.tokenId) ? accounts.connections.revoke(u, params.tokenId) : accounts.revokeAccessToken(u, params.tokenId))
    })
  })
)

const SettingsHandlers = HttpApiBuilder.group(
  PocketPressApi,
  "settings",
  Effect.fn(function* (handlers) {
    const accounts = yield* Accounts
    const aiStore = yield* AiStore
    const user = Effect.gen(function* () { return yield* CurrentUser })
    return handlers.handleAll({
      get: () => Effect.flatMap(user, accounts.settings),
      // Switching AI off also takes back permission to send text: switching it on asks again.
      update: ({ payload }) => Effect.flatMap(user, (u) => Effect.andThen(payload.ai ? Effect.void : aiStore.revoke(u.userId), accounts.updateSettings(u, payload)))
    })
  })
)

const AdminHandlers = HttpApiBuilder.group(
  PocketPressApi,
  "admin",
  Effect.fn(function* (handlers) {
    const accounts = yield* Accounts
    const signUps = yield* SignUps
    const moderation = yield* Moderation
    const publishing = yield* Publishing
    const mailer = yield* Mailer
    const mail = yield* makeAccountMail
    const allowed = parseAllowlist(yield* Config.String("SIGN_IN_ALLOWLIST").pipe(Config.withDefault("")))
    /** The signed-in user, if they're the owner and not already looking through someone else's account. */
    const owner = Effect.gen(function* () {
      const user = yield* CurrentUser
      if (!signUps.isOwner(user.email) || user.ghost !== undefined) return yield* new NotOwner({ message: "Only the owner can do that." })
      return user
    })
    /** The signed-in user, if they're an admin. */
    const admin = Effect.gen(function* () {
      const user = yield* CurrentUser
      if (!signUps.isAdmin(user.email)) return yield* new NotAdmin({ message: "Only an admin can do that." })
      return user
    })
    return handlers.handleAll({
      access: () =>
        Effect.gen(function* () {
          const u = yield* CurrentUser
          const admin = signUps.isAdmin(u.email)
          return {
            admin, owner: signUps.isOwner(u.email) && u.ghost === undefined,
            ...(admin && mailer.kind === "email" ? { email: yield* mailer.lastHour } : {})
          }
        }),
      listInvites: () => Effect.andThen(admin, accounts.listInvites),
      createInvite: ({ payload }) =>
        Effect.gen(function* () {
          const { isNew, ...invite } = yield* accounts.createInvite(yield* admin, payload.email)
          if (mailer.kind === "log") return invite
          // Renewing one sends nothing (it may be from before invitations were emailed), nor does one that lets nobody in.
          const useful = isNew && allowed(invite.email) && (yield* signUps.canJoin(invite.email))
          return { ...invite, emailed: useful && (yield* mail.invitation(invite.email)) }
        }),
      revokeInvite: ({ params }) => Effect.andThen(admin, accounts.revokeInvite(params.inviteId)),
      listUsers: ({ query }) =>
        Effect.gen(function* () {
          yield* owner
          const users = yield* accounts.listUsers(query.q ?? "", 100)
          return users.map((u) => ({ email: u.email, createdAt: u.createdAt, admin: signUps.isAdmin(u.email), owner: signUps.isOwner(u.email) }))
        }),
      ghost: ({ payload }) =>
        Effect.gen(function* () {
          const me = yield* owner
          const target = yield* accounts.findUser(payload.email)
          if (Option.isNone(target)) return yield* new GhostRefused({ message: "There's no account with that email." })
          if (target.value.userId === me.userId) return yield* new GhostRefused({ message: "That's you." })
          // Owners are never ghosted, so nobody can chain their way into an owner's view.
          if (signUps.isOwner(target.value.email)) return yield* new GhostRefused({ message: "Owners can't be viewed through god mode." })
          const started = yield* accounts.startGhost(me, target.value)
          yield* accounts.recordAudit({ actor: me.email, action: "ghost_start", target: target.value.email })
          yield* mail.notice(target.value.email, "owner_viewed")
          yield* setSessionCookie(started.session, GHOST_MINUTES * 60)
          return started.user
        }),
      audit: () => Effect.andThen(owner, accounts.listAudit(200)),
      listReports: () =>
        Effect.gen(function* () {
          yield* admin
          const [reports, down] = yield* Effect.all([moderation.listReports, moderation.takenDownHandles])
          return reports.map((r) => ({ ...r, takenDown: down.has(r.handle) }))
        }),
      resolveReport: ({ params }) => Effect.andThen(admin, moderation.resolveReport(params.reportId)),
      takeDown: ({ params, payload }) =>
        Effect.gen(function* () {
          yield* admin
          const handle = params.handle.trim().toLowerCase()
          const blog = yield* publishing.blogByHandle(handle)
          if (Option.isNone(blog)) return yield* new NoSuchBlog({ handle })
          yield* moderation.setTakenDown(blog.value.userId, handle, payload.takenDown)
          // Public pages (and the cache in front of them) must notice at once.
          yield* publishing.touch(blog.value.userId, handle)
        })
    })
  })
)

const SubscribersHandlers = HttpApiBuilder.group(
  PocketPressApi,
  "subscribers",
  Effect.fn(function* (handlers) {
    const subscribers = yield* Subscribers
    const mailer = yield* Mailer
    return handlers.handleAll({
      list: () =>
        Effect.flatMap(CurrentUser, (user) => Effect.map(subscribers.list(user.userId), (list) => ({ signUpForm: mailer.kind === "email", ...list })))
    })
  })
)

const AccountHandlers = HttpApiBuilder.group(
  PocketPressApi,
  "account",
  Effect.fn(function* (handlers) {
    const accounts = yield* Accounts
    const posts = yield* PostStore
    const fragments = yield* FragmentStore
    const publishing = yield* Publishing
    const moderation = yield* Moderation
    const aiStore = yield* AiStore
    const mailStore = yield* MailStore
    const subscribers = yield* Subscribers
    const views = yield* ViewCounter
    const imageStore = yield* ImageStore
    const imageFiles = yield* ImageFiles
    const exports = yield* exportLimiter
    const exporting = new Set<string>()
    const exportAccount = Effect.fnUntraced(function* (user: User) {
      const summaries = yield* posts.list(user.userId)
      const drafts = yield* Effect.forEach(summaries, (p) => posts.get(user.userId, p.postId), { concurrency: 2 })
      const [settings, blog, series, published, frags, tokens, connections, passkeys] = yield* Effect.all([
        accounts.settings(user), publishing.getBlog(user.userId), publishing.listSeries(user.userId), publishing.listLive(user.userId),
        fragments.list(user.userId), accounts.listAccessTokens(user), accounts.connections.list(user), accounts.listPasskeys(user)
      ])
      const [allowedAt, readsThisMonth, mailBlock] = yield* Effect.all([aiStore.allowedAt(user.userId), aiStore.used(user.userId, monthOf(new Date())), mailStore.blockOf(user.email)])
      const list = yield* subscribers.list(user.userId)
      const subscriptions = yield* Effect.forEach(yield* subscribers.ofEmail(user.email), ({ userId, subscriber }) =>
        Effect.map(publishing.getBlog(userId), (b) => ({ blog: Option.match(b, { onNone: () => "", onSome: (x) => x.handle }), subscriber })))
      // Everything still kept, not just what the screen shows.
      const readerCounts = (yield* views.read(user.userId, firstDay(VIEW_DAYS_KEPT))).map(({ userId: _, ...r }) => r)
      return {
        readerCounts,
        exportedAt: new Date().toISOString(),
        account: { email: user.email, createdAt: user.createdAt },
        settings,
        blog: Option.getOrNull(blog),
        series,
        posts: drafts.flatMap((d) => (Option.isSome(d) ? [d.value] : [])),
        published,
        fragments: frags,
        assistantTokens: tokens,
        assistantConnections: connections,
        passkeys: passkeys.map((p) => p.name),
        ai: { allowedAt: Option.getOrNull(allowedAt), readsThisMonth },
        emailStopped: Option.getOrNull(mailBlock),
        subscribers: list.subscribers,
        pendingSubscribers: list.pending,
        subscriptions
      }
    })
    return handlers.handleAll({
      export: () =>
        Effect.gen(function* () {
          const user = yield* CurrentUser
          // A download reads the whole account: a few an hour, one at a time.
          const wait = exports.take(user.userId)
          if (wait > 0 || exporting.has(user.userId)) {
            return yield* new SlowDown({ retryAfterSeconds: Math.max(wait, 30), message: "You've just downloaded your data. Try again a little later." })
          }
          exporting.add(user.userId)
          return yield* exportAccount(user).pipe(Effect.ensuring(Effect.sync(() => void exporting.delete(user.userId))))
        }),
      delete: ({ payload }) =>
        Effect.gen(function* () {
          const user = yield* CurrentUser
          if (payload.confirm.trim().toLowerCase() !== user.email) {
            return yield* new WrongConfirmation({ message: "Type your email address exactly to delete your account." })
          }
          // Content first, the account last: a failure part way leaves an account that can try again.
          yield* publishing.purge(user.userId)
          yield* subscribers.purge(user.userId)
          yield* subscribers.forgetEmail(user.email)
          yield* views.purge(user.userId)
          yield* purgeImages(user.userId).pipe(Effect.provideService(ImageStore, imageStore), Effect.provideService(ImageFiles, imageFiles))
          yield* posts.purge(user.userId)
          yield* fragments.purge(user.userId)
          yield* moderation.forgetUser(user.userId)
          yield* aiStore.forget(user.userId)
          yield* mailStore.forget(user.email)
          yield* accounts.deleteAccount(user)
        })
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
    const publishes = yield* publishLimiter
    const imageStore = yield* ImageStore
    const owner = Effect.gen(function* () { return (yield* CurrentUser).userId })
    /** Refuse public blog or series text that names a listed domain. Admins are never asked. */
    const checkText = Effect.fnUntraced(function* (handle: string, texts: ReadonlyArray<string>) {
      const user = yield* CurrentUser
      if (signUps.isAdmin(user.email)) return
      const problem = textProblem(texts, { newAccount: isNewAccount(user.createdAt), ownHost: address.ownHost(handle) })
      if (problem) return yield* problem
    })
    /** A series is only public on its writer's blog, so that's whose own links it may hold. */
    const checkSeries = Effect.fnUntraced(function* (userId: string, texts: ReadonlyArray<string>) {
      const blog = yield* publishing.getBlog(userId)
      yield* checkText(Option.match(blog, { onNone: () => "", onSome: (b) => b.handle }), texts)
    })
    const imageProblem = Effect.fnUntraced(function* (userId: string, draft: PostDraft) {
      const ids = draft.blocks.flatMap((b) => (b.type === "image" ? imageIdOf(b.attrs) ?? [] : []))
      if (ids.length === 0) return undefined
      if (ids.length > MAX_IMAGES_PER_POST) {
        return new PublishRefused({ reason: "too-many-images", message: `A post can hold up to ${MAX_IMAGES_PER_POST} pictures, and this one has ${ids.length}.` })
      }
      const ready = yield* imageStore.readyAmong(userId, ids)
      const waiting = ids.filter((id) => !ready.has(id)).length
      if (waiting === 0) return undefined
      return new PublishRefused({ reason: "images-uploading", message: waiting === 1 ? "1 image is still uploading." : `${waiting} images are still uploading.` })
    })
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
          yield* checkText(payload.handle, [payload.title, payload.description])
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
          const user = yield* CurrentUser
          const o = user.userId
          const wait = publishes.take(o)
          if (wait > 0) return yield* new SlowDown({ retryAfterSeconds: wait, message: "You're publishing very quickly. Give it a moment and try again." })
          const draft = yield* store.get(o, params.postId)
          if (Option.isNone(draft)) return yield* new PostNotFound({ postId: params.postId })
          const admin = signUps.isAdmin(user.email)
          const newAccount = !admin && isNewAccount(user.createdAt)
          // Checked against the very draft that would be snapshotted. A stale request is left for publish to refuse.
          if (!admin && draft.value.version === payload.expectedVersion) {
            const blog = yield* publishing.getBlog(o)
            const ownHost = Option.match(blog, { onNone: () => undefined, onSome: (b) => address.ownHost(b.handle) })
            const problem = postProblem(draft.value, { newAccount, ownHost })
            if (problem) return yield* problem
          }
          // Readers must never get a post with a hole in it, and nobody may show another account's picture.
          if (draft.value.version === payload.expectedVersion) {
            const problem = yield* imageProblem(o, draft.value)
            if (problem) return yield* problem
          }
          const published = yield* publishing.publish(o, draft.value, payload, newAccount ? NEW_ACCOUNT_POSTS_PER_DAY : undefined)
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
          yield* checkSeries(o, [payload.title, payload.description])
          return yield* withSeriesInfo(o, yield* publishing.createSeries(o, payload))
        }),
      saveSeries: ({ params, payload }) =>
        Effect.gen(function* () {
          const o = yield* owner
          yield* checkSeries(o, [payload.title, payload.description])
          return yield* withSeriesInfo(o, yield* publishing.saveSeries(o, params.seriesId, payload))
        }),
      deleteSeries: ({ params }) => Effect.flatMap(owner, (o) => publishing.deleteSeries(o, params.seriesId)),
      unpublish: ({ params }) => Effect.flatMap(owner, (o) => publishing.unpublish(o, params.postId))
    })
  })
)

/** All API routes, with the given AI. Tests pass their own; the server uses ApiRoutes. */
export const apiRoutesWith = <E, R>(ai: Layer.Layer<Ai, E, R>) =>
  Layer.mergeAll(
    HttpApiBuilder.layer(PocketPressApi).pipe(
      Layer.provide([SystemHandlers, AuthHandlers, TokensHandlers, SettingsHandlers, AccountHandlers, PasskeysHandlers, AdminHandlers, PostsHandlers, FragmentsHandlers, PublishingHandlers, SubscribersHandlers, StatsHandlers, AiHandlers, ImagesHandlers, DevHandlers]),
      Layer.provide([AuthenticationLive, DevTools.layerFromEnv, ai])
    ),
    SecurityMiddleware
  )

/** All API routes. Needs a PostStore, FragmentStore, Publishing, BlogAddress, Accounts, AiStore, Subscribers, ViewCounter and a Mailer. */
export const ApiRoutes = apiRoutesWith(Ai.layerFromEnv)

