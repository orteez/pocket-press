import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api"
import { Authentication } from "./auth.ts"
import { QuotaExceeded } from "./limits.ts"

/** Longest fragment, in characters. A fragment is a thought, not a post. */
export const MAX_FRAGMENT_LENGTH = 10_000

/**
 * A quick note in the inbox: plain text, captured in a hurry, shaped into a post later.
 * Fragments are small and rarely edited on two devices at once, so the latest edit wins
 * (by `updatedAt`, the device's clock when it was made).
 */
export const Fragment = Schema.Struct({
  fragmentId: Schema.String,
  text: Schema.String.check(Schema.isMaxLength(MAX_FRAGMENT_LENGTH)),
  createdAt: Schema.String.check(Schema.isMaxLength(64)),
  updatedAt: Schema.String.check(Schema.isMaxLength(64)),
  /** The post it went into, once the writer started a post from it. Used fragments leave the inbox. */
  usedIn: Schema.NullOr(Schema.String.check(Schema.isMaxLength(128)))
})
export type Fragment = typeof Fragment.Type

export const FragmentPayload = Schema.Struct({
  text: Fragment.fields.text,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  usedIn: Schema.NullOr(Schema.String.check(Schema.isMaxLength(128)))
})
export type FragmentPayload = typeof FragmentPayload.Type

export class FragmentsApi extends HttpApiGroup.make("fragments")
  .add(
    /** Every fragment, used ones included, newest first. */
    HttpApiEndpoint.get("list", "/", { success: Schema.Array(Fragment) }),
    /**
     * Create or update. Idempotent: the device makes the id. If the server already has a
     * newer edit, it keeps that one; either way it returns what it now stores.
     */
    HttpApiEndpoint.put("save", "/:fragmentId", {
      params: { fragmentId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)) },
      payload: FragmentPayload,
      success: Fragment,
      /** The inbox is full. */
      error: QuotaExceeded
    }),
    HttpApiEndpoint.delete("remove", "/:fragmentId", {
      params: { fragmentId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)) },
      success: HttpApiSchema.NoContent
    })
  )
  .middleware(Authentication)
  .prefix("/fragments")
{}
