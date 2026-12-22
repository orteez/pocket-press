import { Context, Schema } from "effect"
import { NoSuchBlog, ReportView } from "./compliance.ts"
import { SlowDown } from "./limits.ts"
import { AdminUser, AuditEntry, GhostReadOnly, GhostRefused, NotOwner } from "./god.ts"
import { HttpApiEndpoint, HttpApiGroup, HttpApiMiddleware, HttpApiSchema, HttpApiSecurity } from "effect/http-api"

/** Present when the owner is looking at this account through god mode: a read-only view, not a sign-in. */
export const Ghost = Schema.Struct({
  /** Who is looking. */
  by: Schema.String,
  readOnly: Schema.Boolean,
  expiresAt: Schema.String
})
export type Ghost = typeof Ghost.Type

export const User = Schema.Struct({
  userId: Schema.String,
  email: Schema.String,
  createdAt: Schema.String,
  ghost: Schema.optional(Ghost)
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

export class InvalidCredentials extends Schema.TaggedError<InvalidCredentials>()(
  "InvalidCredentials",
  { message: Schema.String },
  { httpApiStatus: 401 }
) {}

/** The link sets a password: whoever opens it must type that password, so nobody can choose someone else's. */
export class PasswordNeeded extends Schema.TaggedError<PasswordNeeded>()(
  "PasswordNeeded",
  { message: Schema.String },
  { httpApiStatus: 401 }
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
    error: [Unauthorized, GhostReadOnly, SlowDown]
  }
) {}

export const Email = Schema.String.check(Schema.isMaxLength(254), Schema.isPattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/))

/** Long enough to resist guessing, with no composition rules (length matters, symbols don't). */
export const MIN_PASSWORD = 8
export const Password = Schema.String.check(Schema.isMinLength(MIN_PASSWORD), Schema.isMaxLength(200))

/** What a writer can switch on or off. Kept on the server, so it covers every device and assistant. */
export const Settings = Schema.Struct({
  /** Assistants (AI over MCP) may connect and add versions. Off: their tokens stop working. */
  ai: Schema.Boolean
})
export type Settings = typeof Settings.Type
export const DEFAULT_SETTINGS: Settings = { ai: true }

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
    // Starts an account (or sets a new password on one): nothing changes until the emailed link is used.
    HttpApiEndpoint.post("register", "/register", {
      payload: Schema.Struct({ email: Email, password: Password }),
      success: SignInLinkSent,
      error: [RateLimited, EmailNotAllowed]
    }),
    HttpApiEndpoint.post("signInWithPassword", "/password", {
      payload: Schema.Struct({ email: Email, password: Schema.String.check(Schema.isMaxLength(200)) }),
      success: User,
      error: [InvalidCredentials, RateLimited]
    }),
    HttpApiEndpoint.post("verify", "/verify", {
      payload: Schema.Struct({ token: Schema.String, password: Schema.optional(Schema.String.check(Schema.isMaxLength(200))) }),
      success: User,
      error: [InvalidSignInLink, PasswordNeeded]
    }),
    HttpApiEndpoint.post("signOut", "/sign-out", {
      success: HttpApiSchema.NoContent
    })
  )
  .add(
    /** Leave god mode: the ghost session ends and the owner is signed back in as themselves. */
    HttpApiEndpoint.post("exitGhost", "/ghost/exit", { success: User, error: GhostRefused }).middleware(Authentication)
  )
  .add(
    HttpApiEndpoint.get("me", "/me", { success: User }).middleware(Authentication)
  )
  .prefix("/auth")
{}

/**
 * Personal access tokens let assistants (over MCP) act for a writer. They can read posts,
 * create drafts and add versions; they never overwrite what the writer wrote.
 */
export const AccessToken = Schema.Struct({
  tokenId: Schema.String,
  name: Schema.String,
  createdAt: Schema.String,
  lastUsedAt: Schema.optional(Schema.String),
  /**
   * Set when the writer let an app connect (OAuth) instead of copying a token. `name` is then what the
   * app calls itself, which nobody has checked: always show `host`, the site it comes from, beside it.
   */
  app: Schema.optional(Schema.Struct({ host: Schema.String, suggests: Schema.Boolean }))
})
export type AccessToken = typeof AccessToken.Type

export const NewAccessToken = Schema.Struct({
  ...AccessToken.fields,
  /** The secret. Shown once; the server keeps only a hash. */
  token: Schema.String
})
export type NewAccessToken = typeof NewAccessToken.Type

/** Prefix of every access token, so leaked tokens are easy to spot and scan for. */
export const ACCESS_TOKEN_PREFIX = "ppat_"
export const MAX_ACCESS_TOKENS = 20

export class TooManyAccessTokens extends Schema.TaggedError<TooManyAccessTokens>()(
  "TooManyAccessTokens",
  { max: Schema.Number },
  { httpApiStatus: 409 }
) {}

export class TokensApi extends HttpApiGroup.make("tokens")
  .add(
    // Tokens and connected apps together, newest first; `revoke` ends either.
    HttpApiEndpoint.get("list", "/", { success: Schema.Array(AccessToken) }),
    HttpApiEndpoint.post("create", "/", {
      payload: Schema.Struct({ name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(60)) }),
      success: NewAccessToken,
      error: TooManyAccessTokens
    }),
    HttpApiEndpoint.delete("revoke", "/:tokenId", {
      params: { tokenId: Schema.String },
      success: HttpApiSchema.NoContent
    })
  )
  .middleware(Authentication)
  .prefix("/tokens")
{}

export class SettingsApi extends HttpApiGroup.make("settings")
  .add(
    HttpApiEndpoint.get("get", "/", { success: Settings }),
    HttpApiEndpoint.put("update", "/", { payload: Settings, success: Settings })
  )
  .middleware(Authentication)
  .prefix("/settings")
{}

/** Who may create an account: anyone, only people who were invited (or run the server), or no one new. */
export const SignUpMode = Schema.Literals(["open", "invite", "closed"])
export type SignUpMode = typeof SignUpMode.Type

/** An invitation is for one email address, works once, and lapses. */
export const INVITE_DAYS = 14

export const Invite = Schema.Struct({
  inviteId: Schema.String,
  email: Schema.String,
  createdAt: Schema.String,
  /** The email of the admin who invited them. */
  createdBy: Schema.String,
  expiresAt: Schema.String,
  /** Set once they've signed up. */
  usedAt: Schema.optional(Schema.String)
})
export type Invite = typeof Invite.Type

/** `emailed`: whether an invitation is on its way to them. Absent when the server has no email service. */
export const InviteMade = Schema.Struct({ ...Invite.fields, emailed: Schema.optional(Schema.Boolean) })
export type InviteMade = typeof InviteMade.Type

/** How the last hour's emails went. Only admins are told, and only when the server sends email. */
export const EmailHealth = Schema.Struct({ sent: Schema.Number, failed: Schema.Number })
export type EmailHealth = typeof EmailHealth.Type

export const AdminAccess = Schema.Struct({ admin: Schema.Boolean, owner: Schema.optional(Schema.Boolean), email: Schema.optional(EmailHealth) })
export type AdminAccess = typeof AdminAccess.Type

export class NotAdmin extends Schema.TaggedError<NotAdmin>()(
  "NotAdmin",
  { message: Schema.String },
  { httpApiStatus: 403 }
) {}

export class AlreadyMember extends Schema.TaggedError<AlreadyMember>()(
  "AlreadyMember",
  { message: Schema.String },
  { httpApiStatus: 409 }
) {}

/** Admins (ADMIN_EMAILS) manage who can sign up. Everyone else gets NotAdmin. */
export class AdminApi extends HttpApiGroup.make("admin")
  .add(
    // Always answers, so the app can ask "am I an admin?" without an error in the console for everyone else.
    HttpApiEndpoint.get("access", "/access", { success: AdminAccess }),
    HttpApiEndpoint.get("listInvites", "/invites", { success: Schema.Array(Invite), error: NotAdmin }),
    HttpApiEndpoint.post("createInvite", "/invites", {
      payload: Schema.Struct({ email: Email }),
      success: InviteMade,
      error: [NotAdmin, AlreadyMember]
    }),
    HttpApiEndpoint.delete("revokeInvite", "/invites/:inviteId", {
      params: { inviteId: Schema.String },
      success: HttpApiSchema.NoContent,
      error: NotAdmin
    }),
    // God mode: the owner (SUPER_ADMIN_EMAILS) only.
    HttpApiEndpoint.get("listUsers", "/users", { query: { q: Schema.optional(Schema.String) }, success: Schema.Array(AdminUser), error: NotOwner }),
    HttpApiEndpoint.post("ghost", "/ghost", { payload: Schema.Struct({ email: Schema.String }), success: User, error: [NotOwner, GhostRefused] }),
    HttpApiEndpoint.get("audit", "/audit", { success: Schema.Array(AuditEntry), error: NotOwner }),
    HttpApiEndpoint.get("listReports", "/reports", { success: Schema.Array(ReportView), error: NotAdmin }),
    HttpApiEndpoint.post("resolveReport", "/reports/:reportId/resolve", {
      params: { reportId: Schema.String },
      success: HttpApiSchema.NoContent,
      error: NotAdmin
    }),
    /** Take a blog off the web (or put it back). Its writer's drafts and account are untouched. */
    HttpApiEndpoint.put("takeDown", "/blogs/:handle/takedown", {
      params: { handle: Schema.String },
      payload: Schema.Struct({ takenDown: Schema.Boolean }),
      success: HttpApiSchema.NoContent,
      error: [NotAdmin, NoSuchBlog]
    })
  )
  .middleware(Authentication)
  .prefix("/admin")
{}
