import { CurrentUser, DEV_EMAIL, DevToolsOff, PocketPressApi, type User } from "@pocketpress/schema"
import { Config, Context, Effect, Layer, Option } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Accounts } from "./Accounts.ts"
import { setSessionCookie } from "./auth.ts"
import { Mailer } from "./Mailer.ts"
import { PostStore } from "./PostStore.ts"
import { samplePosts } from "./samplePosts.ts"

/**
 * Whether local-testing shortcuts are on: DEV_TOOLS=1, no email service and the in-memory store.
 * With real email or a database configured they stay off even if DEV_TOOLS is set, so a stray
 * env var on a real server can't open a back door. They skip invites and sign-in rate limits.
 */
export class DevTools extends Context.Service<DevTools, { readonly enabled: boolean }>()("pocketpress/DevTools") {
  static readonly layerFromEnv = Layer.effect(
    DevTools,
    Effect.gen(function* () {
      const wanted = yield* Config.Boolean("DEV_TOOLS").pipe(Config.withDefault(false))
      const mailer = yield* Mailer
      const store = yield* PostStore
      const enabled = wanted && mailer.kind === "log" && store.kind === "memory"
      if (wanted && !enabled) yield* Effect.logWarning("DEV_TOOLS is set but an email service or a database is configured: dev tools stay off.")
      if (enabled) {
        yield* Effect.logWarning(
          "DEV_TOOLS on: anyone who can reach this server can sign in without a link and add sample posts. Local testing only."
        )
      }
      return DevTools.of({ enabled })
    })
  )
}

/** Post ids are global, so each writer's copy of a sample gets its own. */
const samplePostId = (user: User, key: string) => `p_sample_${key}_${user.userId}`

/** Add any sample posts this writer doesn't have yet. Ones they already have are left as they are. */
export const seedSamplePosts = (user: User) =>
  Effect.gen(function* () {
    const store = yield* PostStore
    let created = 0
    for (const sample of samplePosts) {
      const postId = samplePostId(user, sample.key)
      if (Option.isSome(yield* store.get(user.userId, postId))) continue
      yield* store.sync(user.userId, postId, {
        title: sample.title,
        order: sample.blocks.map((b) => b.id),
        ops: sample.blocks.map((block) => ({ opId: `op_seed_${postId}_${block.id}`, blockId: block.id, baseRev: 0, block }))
      }).pipe(Effect.orDie) // the id embeds the owner's userId, so it can't belong to someone else
      created++
    }
    return { created, skipped: samplePosts.length - created }
  })

export const DevHandlers = HttpApiBuilder.group(
  PocketPressApi,
  "dev",
  Effect.fn(function* (handlers) {
    const { enabled } = yield* DevTools
    const accounts = yield* Accounts
    const store = yield* PostStore
    const off = new DevToolsOff({ message: "Dev tools are off on this server." })
    const guard = enabled ? Effect.void : Effect.fail(off)
    return handlers.handleAll({
      signIn: Effect.fn(function* ({ payload }) {
        yield* guard
        const { user, session } = yield* accounts.signInVerified(payload.email ?? DEV_EMAIL)
        if (payload.seed) yield* Effect.provideService(seedSamplePosts(user), PostStore, store)
        yield* setSessionCookie(session)
        return user
      }),
      seed: Effect.fn(function* () {
        yield* guard
        const user = yield* CurrentUser
        return yield* Effect.provideService(seedSamplePosts(user), PostStore, store)
      })
    })
  })
)
