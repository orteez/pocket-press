import { Schema } from "effect"

/** A reason god mode said no: yourself, another owner, no such person, or you aren't an owner. */
export class GhostRefused extends Schema.TaggedError<GhostRefused>()(
  "GhostRefused",
  { message: Schema.String },
  { httpApiStatus: 409 }
) {}

/** Something that would change the account was tried through a read-only god-mode session. */
export class GhostReadOnly extends Schema.TaggedError<GhostReadOnly>()(
  "GhostReadOnly",
  { message: Schema.String },
  { httpApiStatus: 403 }
) {}

/** The request needs the owner (SUPER_ADMIN_EMAILS), not just an admin. */
export class NotOwner extends Schema.TaggedError<NotOwner>()(
  "NotOwner",
  { message: Schema.String },
  { httpApiStatus: 403 }
) {}

/** How long a ghost session lasts at most. */
export const GHOST_MINUTES = 60

export const AUDIT_ACTIONS = ["ghost_start", "ghost_exit"] as const
export const AuditAction = Schema.Literals(AUDIT_ACTIONS)
export type AuditAction = typeof AuditAction.Type

/** Who did what to whose account, kept so god mode can't be used quietly. */
export const AuditEntry = Schema.Struct({
  at: Schema.String,
  actor: Schema.String,
  action: AuditAction,
  target: Schema.optional(Schema.String),
  detail: Schema.optional(Schema.String)
})
export type AuditEntry = typeof AuditEntry.Type

/** A person as the owner's user list shows them. */
export const AdminUser = Schema.Struct({
  email: Schema.String,
  createdAt: Schema.String,
  admin: Schema.Boolean,
  owner: Schema.Boolean
})
export type AdminUser = typeof AdminUser.Type
