import {
  PocketPressApi, type AccessToken, type Fragment, type FragmentPayload, type NewAccessToken, type PostDraft, type PostSummary, type ServerStatus, type SignInLinkSent, type SyncRequest,
  type SyncResponse, type User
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

const run = <A>(f: (c: Effect.Success<typeof client>) => Effect.Effect<A, unknown>): Promise<A> =>
  Effect.runPromise(
    Effect.flatMap(client, f).pipe(
      Effect.tapError((e) =>
        Predicate.isTagged(e, "Unauthorized") ? Effect.sync(() => window.dispatchEvent(new Event(SIGNED_OUT_EVENT))) : Effect.void
      )
    )
  )

/** A failure the user should read, as opposed to the network being down. */
export class AuthProblem extends Error {}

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
  verify: (token: string): Promise<User> =>
    run((c) =>
      c.auth.verify({ payload: { token } }).pipe(
        Effect.catchTag("InvalidSignInLink", (e) => Effect.fail(new AuthProblem(e.message)))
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

  listPosts: (): Promise<ReadonlyArray<PostSummary>> => run((c) => c.posts.list()),
  removePost: (postId: string): Promise<void> => run((c) => c.posts.remove({ params: { postId } })),
  /** null when the server has no such post (new, or wiped by a restart of the in-memory store). */
  getPost: (postId: string): Promise<PostDraft | null> =>
    run((c) => c.posts.get({ params: { postId } }).pipe(Effect.catchTag("PostNotFound", () => Effect.succeed(null)))),
  sync: (postId: string, payload: SyncRequest): Promise<SyncResponse> =>
    run((c) => c.posts.sync({ params: { postId }, payload })),

  listFragments: (): Promise<ReadonlyArray<Fragment>> => run((c) => c.fragments.list()),
  saveFragment: (fragmentId: string, payload: FragmentPayload): Promise<Fragment> =>
    run((c) => c.fragments.save({ params: { fragmentId }, payload })),
  removeFragment: (fragmentId: string): Promise<void> => run((c) => c.fragments.remove({ params: { fragmentId } }))
}
