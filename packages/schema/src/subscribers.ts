import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api"
import { Authentication } from "./auth.ts"

/** Addresses one blog's list can hold, unconfirmed ones included. */
export const MAX_SUBSCRIBERS_PER_BLOG = 10_000
/** How long a confirmation link works. An address that isn't confirmed by then is forgotten. */
export const SUBSCRIBE_CONFIRM_DAYS = 7
export const MAX_SUBSCRIBER_EMAIL = 254

/**
 * The addresses readers can sign up with: plain ASCII, one address and nothing else. A comma would
 * make it two recipients, and one starting with `=`, `+` or `-` is a formula in a spreadsheet.
 */
export const SUBSCRIBER_EMAIL = /^[a-z0-9_][a-z0-9._%+'-]{0,63}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/

/** A reader who confirmed their address. Addresses nobody has confirmed are never shown: anyone could have typed them. */
export const Subscriber = Schema.Struct({
  email: Schema.String,
  status: Schema.Literals(["confirmed", "unsubscribed"]),
  confirmedAt: Schema.String,
  unsubscribedAt: Schema.optional(Schema.String)
})
export type Subscriber = typeof Subscriber.Type

export const SubscriberList = Schema.Struct({
  /** Whether this server shows the sign-up form at all: it needs an email service. */
  signUpForm: Schema.Boolean,
  /** Newest confirmation first. */
  subscribers: Schema.Array(Subscriber),
  /** Sign-ups still waiting for their link to be opened. */
  pending: Schema.Number
})
export type SubscriberList = typeof SubscriberList.Type

export class SubscribersApi extends HttpApiGroup.make("subscribers")
  .add(HttpApiEndpoint.get("list", "/", { success: SubscriberList }))
  .middleware(Authentication)
  .prefix("/subscribers")
{}
