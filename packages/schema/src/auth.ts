import { Context, Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiMiddleware, HttpApiSchema, HttpApiSecurity } from "effect/http-api"

export const User = Schema.Struct({
  userId: Schema.String,
  email: Schema.String,
  createdAt: Schema.String
})
export type User = typeof User.Type

/** Name of the session cookie (httpOnly; the writer never reads it). */
export const SESSION_COOKIE = "pp_session"

/** Sign-in links last this long and work once. */
export const SIGN_IN_LINK_MINUTES = 15

export class Unauthorized extends Schema.TaggedError<Unauthorized>()(
  "Unauthorized",
  { message: Schema.String },
  { httpApiStatus: 401 }
) {}

export class RateLimited extends Schema.TaggedError<RateLimited>()(
  "RateLimited",
  { retryAfterSeconds: Schema.Number },
  { httpApiStatus: 429 }
) {}

export class EmailNotAllowed extends Schema.TaggedError<EmailNotAllowed>()(
  "EmailNotAllowed",
  { message: Schema.String },
  { httpApiStatus: 403 }
) {}

export class InvalidSignInLink extends Schema.TaggedError<InvalidSignInLink>()(
  "InvalidSignInLink",
  { message: Schema.String },
  { httpApiStatus: 400 }
) {}

/** The signed-in user, provided to handlers by the Authentication middleware. */
export class CurrentUser extends Context.Service<CurrentUser, User>()("pocketpress/CurrentUser") {}

/** Session cookie auth for the writer's API. The browser sends the cookie on its own. */
export class Authentication extends HttpApiMiddleware.Service<Authentication, { provides: CurrentUser; requires: never }>()(
  "pocketpress/Authentication",
  {
    security: { session: HttpApiSecurity.apiKey({ key: SESSION_COOKIE, in: "cookie" }) },
    error: Unauthorized
  }
) {}

export const Email = Schema.String.check(Schema.isMaxLength(254), Schema.isPattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/))

export const SignInLinkSent = Schema.Struct({
  /**
   * Only when the server has no email service (testing): the link itself, so the writer can
   * show it. Never set when email is configured.
   */
  devLink: Schema.optional(Schema.String)
})
export type SignInLinkSent = typeof SignInLinkSent.Type

export class AuthApi extends HttpApiGroup.make("auth")
  .add(
    HttpApiEndpoint.post("requestLink", "/link", {
      payload: Schema.Struct({ email: Email }),
      success: SignInLinkSent,
      error: [RateLimited, EmailNotAllowed]
    }),
    HttpApiEndpoint.post("verify", "/verify", {
      payload: Schema.Struct({ token: Schema.String }),
      success: User,
      error: InvalidSignInLink
    }),
    HttpApiEndpoint.post("signOut", "/sign-out", {
      success: HttpApiSchema.NoContent
    })
  )
  .add(
    HttpApiEndpoint.get("me", "/me", { success: User }).middleware(Authentication)
  )
  .prefix("/auth")
{}
