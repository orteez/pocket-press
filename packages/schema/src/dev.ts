import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api"
import { Authentication, Email, User } from "./auth.ts"

/**
 * Local-testing shortcuts. The server only honours them when started with DEV_TOOLS=1 and no
 * email service (`pnpm dev` does this); otherwise every endpoint answers 404, as if absent.
 */

/** Who the one-tap test sign-in signs in as, when no email is given. */
export const DEV_EMAIL = "dev@pocketpress.test"

export class DevToolsOff extends Schema.TaggedError<DevToolsOff>()(
  "DevToolsOff",
  { message: Schema.String },
  { httpApiStatus: 404 }
) {}

export const SeedResult = Schema.Struct({
  /** Sample posts added for this writer. */
  created: Schema.Number,
  /** Sample posts the writer already had, left alone. */
  skipped: Schema.Number
})
export type SeedResult = typeof SeedResult.Type

export class DevApi extends HttpApiGroup.make("dev")
  .add(
    /** Sign straight in, no link, creating the user if new. Sample posts too, with `seed`. */
    HttpApiEndpoint.post("signIn", "/sign-in", {
      payload: Schema.Struct({ email: Schema.optional(Email), seed: Schema.optional(Schema.Boolean) }),
      success: User,
      error: DevToolsOff
    })
  )
  .add(
    /** Add the sample posts to the signed-in writer's account. Safe to repeat. */
    HttpApiEndpoint.post("seed", "/seed", { success: SeedResult, error: DevToolsOff }).middleware(Authentication)
  )
  .prefix("/dev")
{}
