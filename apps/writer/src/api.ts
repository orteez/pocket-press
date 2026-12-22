import {
  PocketPressApi, type AccessToken, type AccountExport, type AdminAccess, type AdminUser, type AuditEntry, type ReportView, type Blog, type BlogSettings, type Invite, type InviteMade, type Publication, type PublishRequest, type ReaderCounts, type Settings, type Series, type SeriesSettings, type Fragment, type FragmentPayload, type NewAccessToken, type PostDraft, type PostSummary, type ServerStatus, type SeedResult, type SignInLinkSent, type SyncRequest,
  type SyncResponse, type SubscriberList, type User, type AiAccount, type ImageUpload, type ImageUploadRequest, type FixRequest, type FixResponse, type ReadRequest, type ReadResponse, type SuggestRequest, type SuggestResponse
} from "@pocketpress/schema"
import { Effect, flow, Predicate } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { HttpApiClient } from "effect/http-api"

/** Typed client generated from the shared API definition. Same origin: Vite proxies /api in dev. */
const client = HttpApiClient.make(PocketPressApi, {
  transformClient: HttpClient.mapRequest(flow(HttpClientRequest.prependUrl(window.location.origin)))
}).pipe(Effect.provide(FetchHttpClient.layer))

/** Fired when the server says the session is gone (expired, signed out elsewhere, server restarted). */
export const SIGNED_OUT_EVENT = "pp:signed-out"

/** No answer for this long counts as the server being down: a hung request must not hold the sync engine forever. */
const REQUEST_TIMEOUT_MS = 45_000
/** At most this many requests in flight from one phone; the rest wait their turn. */
const MAX_IN_FLIGHT = 4
let inFlight = 0
const waiting: Array<() => void> = []
const acquire = (): Promise<void> => (inFlight < MAX_IN_FLIGHT ? (inFlight++, Promise.resolve()) : new Promise((resolve) => waiting.push(resolve)))
const release = () => {
  const next = waiting.shift()
  if (next) next() // the slot passes straight on
  else inFlight--
}

export const run = async <A>(f: (c: Effect.Success<typeof client>) => Effect.Effect<A, unknown>, timeoutMs = REQUEST_TIMEOUT_MS): Promise<A> => {
  await acquire()
  try {
    return await Effect.runPromise(
      Effect.flatMap(client, f).pipe(
        Effect.tapError((e) =>
          Predicate.isTagged(e, "Unauthorized") ? Effect.sync(() => window.dispatchEvent(new Event(SIGNED_OUT_EVENT))) : Effect.void
        ),
        Effect.timeoutOrElse({ duration: timeoutMs, orElse: () => Effect.fail(new Error("The server took too long to answer.")) })
      )
    )
  } finally {
    release()
  }
}

/**
 * A request to the AI. It takes a minute or more, so it doesn't hold one of the slots above (a sync
 * must never wait behind it), waits longer than the server does, and aborting `signal` cancels it.
 */
const AI_TIMEOUT_MS = 180_000
const runAi = <A>(f: (c: Effect.Success<typeof client>) => Effect.Effect<A, unknown>, signal: AbortSignal): Promise<A> =>
  Effect.runPromise(
    Effect.flatMap(client, f).pipe(
      Effect.tapError((e) =>
        Predicate.isTagged(e, "Unauthorized") ? Effect.sync(() => window.dispatchEvent(new Event(SIGNED_OUT_EVENT))) : Effect.void
      ),
      Effect.timeoutOrElse({ duration: AI_TIMEOUT_MS, orElse: () => Effect.fail(new Error("The server took too long to answer.")) })
    ),
    { signal }
  )

/** Why the AI didn't answer, in words for the writer. */
export class AiProblem extends Error {
  constructor(message: string, readonly retry: boolean = false, readonly needsPermission: boolean = false) {
    super(message)
  }
}

/** The server's own reasons for not answering (AiOff, AiFailed…, and SlowDown), as opposed to the network's. */
const isAiError = (e: { _tag: string }): e is { _tag: string; message: string } => /^Ai|^SlowDown$/.test(e._tag)
const inWords = (e: { _tag: string; message: string }) =>
  Effect.fail(new AiProblem(e.message, e._tag === "AiFailed" || e._tag === "SlowDown", e._tag === "AiNotAllowed"))

/** A failure the user should read, as opposed to the network being down. */
export class AuthProblem extends Error {}
/** The sign-in link also sets a password, and wants it typed before it signs in. */
export class PasswordNeededProblem extends AuthProblem {}

/** The account is full: the server refused to store this. Retrying won't help until something is deleted. */
export class QuotaProblem extends Error {
  readonly refused = true
}

/** Publishing was refused for a reason the writer can act on. */
export class PublishProblem extends Error {
  constructor(message: string, readonly kind: "noBlog" | "changed" | "empty" | "missing" | "handleTaken" | "invalid" | "refused") {
    super(message)
  }
}

const minutes = (s: number) => Math.max(1, Math.ceil(s / 60))

export const api = {
  status: (): Promise<ServerStatus> => run((c) => c.status()),

  requestLink: (email: string): Promise<SignInLinkSent> =>
    run((c) =>
      c.auth.requestLink({ payload: { email } }).pipe(
        Effect.catchTags({
          RateLimited: (e) => Effect.fail(new AuthProblem(`Too many sign-in links for now. Try again in ${minutes(e.retryAfterSeconds)} min.`)),
          EmailNotAllowed: (e) => Effect.fail(new AuthProblem(e.message)),
          SchemaError: () => Effect.fail(new AuthProblem("That doesn't look like an email address."))
        })
      )
    ),
  /** Starts an account, or sets a new password: it takes effect when the emailed link is used. */
  register: (email: string, password: string): Promise<SignInLinkSent> =>
    run((c) =>
      c.auth.register({ payload: { email, password } }).pipe(
        Effect.catchTags({
          RateLimited: (e) => Effect.fail(new AuthProblem(`Too many requests for now. Try again in ${minutes(e.retryAfterSeconds)} min.`)),
          EmailNotAllowed: (e) => Effect.fail(new AuthProblem(e.message)),
          SchemaError: () => Effect.fail(new AuthProblem("Use a real email address and a password of at least 8 characters."))
        })
      )
    ),
  signInWithPassword: (email: string, password: string): Promise<User> =>
    run((c) =>
      c.auth.signInWithPassword({ payload: { email, password } }).pipe(
        Effect.catchTags({
          InvalidCredentials: (e) => Effect.fail(new AuthProblem(e.message)),
          RateLimited: (e) => Effect.fail(new AuthProblem(`Too many wrong passwords. Try again in ${minutes(e.retryAfterSeconds)} min, or email yourself a link.`)),
          SchemaError: () => Effect.fail(new AuthProblem("That doesn't look like an email address."))
        })
      )
    ),
  isAdmin: (): Promise<boolean> => run((c) => c.admin.access()).then((r) => r.admin),
  /** Whether this account administers the server, and whether it's the owner (god mode). */
  access: (): Promise<AdminAccess & { owner: boolean }> => run((c) => c.admin.access()).then((r) => ({ ...r, owner: r.owner === true })),
  listUsers: (q: string): Promise<ReadonlyArray<AdminUser>> =>
    run((c) => c.admin.listUsers({ query: q.trim() ? { q: q.trim() } : {} }).pipe(Effect.catchTag("NotOwner", (e) => Effect.fail(new AuthProblem(e.message))))),
  listAudit: (): Promise<ReadonlyArray<AuditEntry>> =>
    run((c) => c.admin.audit().pipe(Effect.catchTag("NotOwner", (e) => Effect.fail(new AuthProblem(e.message))))),
  /** Start looking at someone's account, read-only. The browser's session becomes theirs until `exitGhost`. */
  startGhost: (email: string): Promise<User> =>
    run((c) => c.admin.ghost({ payload: { email } }).pipe(Effect.catchTags({ NotOwner: (e) => Effect.fail(new AuthProblem(e.message)), GhostRefused: (e) => Effect.fail(new AuthProblem(e.message)) }))),
  exitGhost: (): Promise<User> =>
    run((c) => c.auth.exitGhost().pipe(Effect.catchTag("GhostRefused", (e) => Effect.fail(new AuthProblem(e.message))))),
  /** The invites, or null when this account isn't an admin. */
  listInvites: (): Promise<ReadonlyArray<Invite> | null> =>
    run((c) => c.admin.listInvites().pipe(Effect.catchTag("NotAdmin", () => Effect.succeed(null)))),
  createInvite: (email: string): Promise<InviteMade> =>
    run((c) =>
      c.admin.createInvite({ payload: { email } }).pipe(
        Effect.catchTags({
          AlreadyMember: (e) => Effect.fail(new AuthProblem(e.message)),
          NotAdmin: (e) => Effect.fail(new AuthProblem(e.message)),
          SchemaError: () => Effect.fail(new AuthProblem("That doesn't look like an email address."))
        })
      )
    ),
  revokeInvite: (inviteId: string): Promise<void> =>
    run((c) => c.admin.revokeInvite({ params: { inviteId } }).pipe(Effect.catchTag("NotAdmin", () => Effect.void))),
  /** Reports about blogs, or null when this account isn't an admin. */
  listReports: (): Promise<ReadonlyArray<ReportView> | null> =>
    run((c) => c.admin.listReports().pipe(Effect.catchTag("NotAdmin", () => Effect.succeed(null)))),
  resolveReport: (reportId: string): Promise<void> =>
    run((c) => c.admin.resolveReport({ params: { reportId } }).pipe(Effect.catchTag("NotAdmin", () => Effect.void))),
  takeDown: (handle: string, takenDown: boolean): Promise<void> =>
    run((c) =>
      c.admin.takeDown({ params: { handle }, payload: { takenDown } }).pipe(
        Effect.catchTags({ NotAdmin: (e) => Effect.fail(new AuthProblem(e.message)), NoSuchBlog: () => Effect.fail(new AuthProblem("That blog no longer exists.")) })
      )
    ),
  /** Everything the server holds about this account. */
  exportAccount: (): Promise<AccountExport> => run((c) => c.account.export(), 5 * 60_000),
  /** Erases the account and all its content on the server. */
  deleteAccount: (confirm: string): Promise<void> =>
    run((c) => c.account.delete({ payload: { confirm } }).pipe(Effect.catchTag("WrongConfirmation", (e) => Effect.fail(new AuthProblem(e.message))))),
  getSettings: (): Promise<Settings> => run((c) => c.settings.get()),
  updateSettings: (settings: Settings): Promise<Settings> => run((c) => c.settings.update({ payload: settings })),
  verify: (token: string, password?: string): Promise<User> =>
    run((c) =>
      c.auth.verify({ payload: password === undefined ? { token } : { token, password } }).pipe(
        Effect.catchTags({
          InvalidSignInLink: (e) => Effect.fail(new AuthProblem(e.message)),
          PasswordNeeded: (e) => Effect.fail(new PasswordNeededProblem(e.message))
        })
      )
    ),
  /** null when not signed in. Rejects when the server can't be reached. */
  me: (): Promise<User | null> =>
    Effect.runPromise(Effect.flatMap(client, (c) => c.auth.me().pipe(Effect.catchTag("Unauthorized", () => Effect.succeed(null))))),
  signOut: (): Promise<void> => run((c) => c.auth.signOut()),

  listTokens: (): Promise<ReadonlyArray<AccessToken>> => run((c) => c.tokens.list()),
  createToken: (name: string): Promise<NewAccessToken> =>
    run((c) =>
      c.tokens.create({ payload: { name } }).pipe(
        Effect.catchTag("TooManyAccessTokens", (e) => Effect.fail(new AuthProblem(`You can have up to ${e.max} tokens. Revoke one first.`)))
      )
    ),
  revokeToken: (tokenId: string): Promise<void> => run((c) => c.tokens.revoke({ params: { tokenId } })),

  /** Local testing only (server started with DEV_TOOLS=1): sign in without a link. */
  devSignIn: (opts: { email?: string; seed?: boolean } = {}): Promise<User> =>
    run((c) =>
      c.dev.signIn({ payload: { ...(opts.email ? { email: opts.email } : {}), ...(opts.seed ? { seed: true } : {}) } }).pipe(
        Effect.catchTags({
          DevToolsOff: (e) => Effect.fail(new AuthProblem(e.message)),
          SchemaError: () => Effect.fail(new AuthProblem("That doesn't look like an email address."))
        })
      )
    ),
  /** Local testing only: add the sample posts to this account. */
  seedSamplePosts: (): Promise<SeedResult> => run((c) => c.dev.seed()),

  aiAccount: (): Promise<AiAccount> => run((c) => c.ai.account()),
  /** The writer agrees to their text going to the AI provider. */
  aiAllow: (): Promise<void> => run((c) => c.ai.allow()),
  aiRead: (payload: ReadRequest, signal: AbortSignal): Promise<ReadResponse> => runAi((c) => c.ai.read({ payload }).pipe(Effect.catchIf(isAiError, inWords)), signal),
  aiSuggest: (payload: SuggestRequest, signal: AbortSignal): Promise<SuggestResponse> => runAi((c) => c.ai.suggest({ payload }).pipe(Effect.catchIf(isAiError, inWords)), signal),
  aiFix: (payload: FixRequest, signal: AbortSignal): Promise<FixResponse> => runAi((c) => c.ai.fix({ payload }).pipe(Effect.catchIf(isAiError, inWords)), signal),

  imageUpload: (imageId: string, payload: ImageUploadRequest): Promise<ImageUpload> =>
    run((c) => c.images.upload({ params: { imageId }, payload }).pipe(Effect.catchTag("QuotaExceeded", (e) => Effect.fail(new QuotaProblem(e.message))))),
  /** "Not uploaded" is worth another try, so it mustn't read as a refusal. */
  imageConfirm: (imageId: string): Promise<ImageUpload> =>
    run((c) => c.images.confirm({ params: { imageId } }).pipe(Effect.catchTag("ImageNotUploaded", (e) => Effect.fail(new Error(e.message))))),

  listPosts: (): Promise<ReadonlyArray<PostSummary>> => run((c) => c.posts.list()),
  removePost: (postId: string): Promise<void> => run((c) => c.posts.remove({ params: { postId } })),
  /** null when the server has no such post (new, or wiped by a restart of the in-memory store). */
  getPost: (postId: string): Promise<PostDraft | null> =>
    run((c) => c.posts.get({ params: { postId } }).pipe(Effect.catchTag("PostNotFound", () => Effect.succeed(null)))),
  sync: (postId: string, payload: SyncRequest): Promise<SyncResponse> =>
    run((c) => c.posts.sync({ params: { postId }, payload }).pipe(Effect.catchTag("QuotaExceeded", (e) => Effect.fail(new QuotaProblem(e.message))))),

  getBlog: (): Promise<Blog | null> => run((c) => c.publishing.getBlog()),
  saveBlog: (settings: BlogSettings): Promise<Blog> =>
    run((c) =>
      c.publishing.saveBlog({ payload: settings }).pipe(
        Effect.catchTags({
          PublishRefused: (e) => Effect.fail(new PublishProblem(e.message, "refused")),
          HandleReserved: (e) => Effect.fail(new PublishProblem(
            e.official ? `“${e.handle}” is kept for the PocketPress team. Try another address.` : `“${e.handle}” can't be used as an address. Try another.`,
            "handleTaken"
          )),
          HandleTaken: (e) => Effect.fail(new PublishProblem(`“${e.handle}” is taken. Try another address.`, "handleTaken")),
          SchemaError: () => Effect.fail(new PublishProblem("Check the address: 3 to 30 lowercase letters, digits or dashes, and not a reserved word like “www”.", "invalid"))
        })
      )
    ),
  /** `timeoutMs`: an export shouldn't wait long for it. */
  listSubscribers: (timeoutMs?: number): Promise<SubscriberList> => run((c) => c.subscribers.list(), timeoutMs),
  listPublished: (): Promise<ReadonlyArray<Publication>> => run((c) => c.publishing.listPublished()),
  publish: (postId: string, payload: PublishRequest): Promise<Publication> =>
    run((c) =>
      c.publishing.publish({ params: { postId }, payload }).pipe(
        Effect.catchTags({
          PublishRefused: (e) => Effect.fail(new PublishProblem(e.message, "refused")),
          BlogNotSetUp: (e) => Effect.fail(new PublishProblem(e.message, "noBlog")),
          DraftChanged: () => Effect.fail(new PublishProblem("This post just changed on another device. Check it, then publish again.", "changed")),
          NothingToPublish: (e) => Effect.fail(new PublishProblem(e.message, "empty")),
          PostNotFound: () => Effect.fail(new PublishProblem("This post isn't on the server yet. Connect and try again.", "missing")),
          SeriesNotFound: () => Effect.fail(new PublishProblem("That series was deleted. Pick another.", "missing"))
        })
      )
    ),
  unpublish: (postId: string): Promise<void> => run((c) => c.publishing.unpublish({ params: { postId } })),

  readerCounts: (): Promise<ReaderCounts> => run((c) => c.stats.read()),

  listSeries: (): Promise<ReadonlyArray<Series>> => run((c) => c.publishing.listSeries()),
  createSeries: (payload: SeriesSettings): Promise<Series> =>
    run((c) =>
      c.publishing.createSeries({ payload }).pipe(
        Effect.catchTags({
          PublishRefused: (e) => Effect.fail(new PublishProblem(e.message, "refused")),
          BlogNotSetUp: (e) => Effect.fail(new PublishProblem(e.message, "noBlog")),
          TooManySeries: (e) => Effect.fail(new PublishProblem(e.message, "invalid")),
          SchemaError: () => Effect.fail(new PublishProblem("Give the series a title of up to 80 characters.", "invalid"))
        })
      )
    ),
  saveSeries: (seriesId: string, payload: SeriesSettings): Promise<Series> =>
    run((c) =>
      c.publishing.saveSeries({ params: { seriesId }, payload }).pipe(
        Effect.catchTags({
          PublishRefused: (e) => Effect.fail(new PublishProblem(e.message, "refused")),
          SeriesNotFound: () => Effect.fail(new PublishProblem("That series no longer exists.", "missing")),
          SchemaError: () => Effect.fail(new PublishProblem("Give the series a title of up to 80 characters.", "invalid"))
        })
      )
    ),
  deleteSeries: (seriesId: string): Promise<void> => run((c) => c.publishing.deleteSeries({ params: { seriesId } })),

  listFragments: (): Promise<ReadonlyArray<Fragment>> => run((c) => c.fragments.list()),
  saveFragment: (fragmentId: string, payload: FragmentPayload): Promise<Fragment> =>
    run((c) => c.fragments.save({ params: { fragmentId }, payload }).pipe(Effect.catchTag("QuotaExceeded", (e) => Effect.fail(new QuotaProblem(e.message))))),
  removeFragment: (fragmentId: string): Promise<void> => run((c) => c.fragments.remove({ params: { fragmentId } }))
}
