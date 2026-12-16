import { Schema } from "effect"

/** Why a reader is reporting a blog. Kept short: the details field says the rest. */
export const REPORT_REASONS = ["copyright", "illegal", "abuse", "spam", "other"] as const
export const ReportReason = Schema.Literals(REPORT_REASONS)
export type ReportReason = typeof ReportReason.Type

export const MAX_REPORT_DETAILS = 2000

/** What a reader sends from the "Report this blog" page. No account needed. */
export const NewReport = Schema.Struct({
  handle: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(60)),
  /** The post's address within the blog, when the report is about one post. */
  postSlug: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
  reason: ReportReason,
  details: Schema.String.check(Schema.isMaxLength(MAX_REPORT_DETAILS)),
  /** How to reach the reporter, if they want a reply. */
  contact: Schema.optional(Schema.String.check(Schema.isMaxLength(200)))
})
export type NewReport = typeof NewReport.Type

export const Report = Schema.Struct({
  reportId: Schema.String,
  ...NewReport.fields,
  createdAt: Schema.String,
  /** When an admin dealt with it. */
  resolvedAt: Schema.optional(Schema.String)
})
export type Report = typeof Report.Type

/** A report as an admin sees it: with whether the blog is off the web right now. */
export const ReportView = Schema.Struct({ ...Report.fields, takenDown: Schema.Boolean })
export type ReportView = typeof ReportView.Type

export class NoSuchBlog extends Schema.TaggedError<NoSuchBlog>()(
  "NoSuchBlog",
  { handle: Schema.String },
  { httpApiStatus: 404 }
) {}

/** Deleting an account asks for the email typed back, so it can't happen by a stray tap. */
export class WrongConfirmation extends Schema.TaggedError<WrongConfirmation>()(
  "WrongConfirmation",
  { message: Schema.String },
  { httpApiStatus: 400 }
) {}
