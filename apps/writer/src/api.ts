import { PocketPressApi, type PostDraft, type PostSummary, type ServerStatus, type SyncRequest, type SyncResponse } from "@pocketpress/schema"
import { Effect, flow } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { HttpApiClient } from "effect/http-api"

/** Typed client generated from the shared API definition. Same origin: Vite proxies /api in dev. */
const client = HttpApiClient.make(PocketPressApi, {
  transformClient: HttpClient.mapRequest(flow(HttpClientRequest.prependUrl(window.location.origin)))
}).pipe(Effect.provide(FetchHttpClient.layer))

const run = <A>(f: (c: Effect.Success<typeof client>) => Effect.Effect<A, unknown>): Promise<A> =>
  Effect.runPromise(Effect.flatMap(client, f))

export const api = {
  status: (): Promise<ServerStatus> => run((c) => c.status()),
  listPosts: (): Promise<ReadonlyArray<PostSummary>> => run((c) => c.posts.list()),
  removePost: (postId: string): Promise<void> => run((c) => c.posts.remove({ params: { postId } })),
  /** null when the server has no such post (new, or wiped by a restart of the in-memory store). */
  getPost: (postId: string): Promise<PostDraft | null> =>
    run((c) => c.posts.get({ params: { postId } }).pipe(Effect.catchTag("PostNotFound", () => Effect.succeed(null)))),
  sync: (postId: string, payload: SyncRequest): Promise<SyncResponse> =>
    run((c) => c.posts.sync({ params: { postId }, payload }))
}
