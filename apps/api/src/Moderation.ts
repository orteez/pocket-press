import type { NewReport, Report } from "@pocketpress/schema"
import { Context, Effect, Layer } from "effect"
import { randomBytes } from "node:crypto"
import { Db } from "./Db.ts"

export interface ModerationShape {
  /** Keep a reader's report. Reports outlive the blog and its writer's account: they're the record of what was asked and done. */
  readonly report: (report: NewReport) => Effect.Effect<Report>
  /** Newest first, resolved ones included. */
  readonly listReports: Effect.Effect<ReadonlyArray<Report>>
  readonly resolveReport: (reportId: string) => Effect.Effect<void>
  /** Take a blog off the web, or put it back. Keyed by the writer, so a changed handle doesn't bring it back. */
  readonly setTakenDown: (userId: string, handle: string, takenDown: boolean) => Effect.Effect<void>
  readonly isTakenDown: (userId: string) => Effect.Effect<boolean>
  /** Handles of blogs that are off the web right now. */
  readonly takenDownHandles: Effect.Effect<ReadonlySet<string>>
  /** The account was deleted: the takedown goes with it (the handle is free again). */
  readonly forgetUser: (userId: string) => Effect.Effect<void>
}

const newReportId = () => `rep_${randomBytes(9).toString("base64url")}`
const clean = (r: NewReport): NewReport => ({
  handle: r.handle.trim().toLowerCase(), reason: r.reason, details: r.details.trim(),
  ...(r.postSlug?.trim() ? { postSlug: r.postSlug.trim() } : {}), ...(r.contact?.trim() ? { contact: r.contact.trim() } : {})
})

export class Moderation extends Context.Service<Moderation, ModerationShape>()("pocketpress/Moderation") {
  static readonly layerMemory = Layer.sync(Moderation, () => {
    const reports: Array<Report> = []
    const takedowns = new Map<string, string>() // userId -> handle
    return Moderation.of({
      report: (r) =>
        Effect.sync(() => {
          const report: Report = { reportId: newReportId(), ...clean(r), createdAt: new Date().toISOString() }
          reports.push(report)
          return report
        }),
      listReports: Effect.sync(() => [...reports].sort((a, b) => b.createdAt.localeCompare(a.createdAt))),
      resolveReport: (id) =>
        Effect.sync(() => {
          const i = reports.findIndex((r) => r.reportId === id)
          if (i >= 0 && reports[i]!.resolvedAt === undefined) reports[i] = { ...reports[i]!, resolvedAt: new Date().toISOString() }
        }),
      setTakenDown: (userId, handle, on) => Effect.sync(() => void (on ? takedowns.set(userId, handle) : takedowns.delete(userId))),
      isTakenDown: (userId) => Effect.sync(() => takedowns.has(userId)),
      takenDownHandles: Effect.sync(() => new Set(takedowns.values())),
      forgetUser: (userId) => Effect.sync(() => void takedowns.delete(userId))
    })
  })
}

const reportOf = (r: Record<string, any>): Report => ({
  reportId: r.report_id, handle: r.handle, reason: r.reason, details: r.details, createdAt: r.created_at,
  ...(r.post_slug ? { postSlug: r.post_slug } : {}), ...(r.contact ? { contact: r.contact } : {}), ...(r.resolved_at ? { resolvedAt: r.resolved_at } : {})
})

export const moderationPg = Layer.effect(
  Moderation,
  Effect.gen(function* () {
    const db = yield* Db
    return Moderation.of({
      report: (r) =>
        Effect.gen(function* () {
          const c = clean(r)
          const report: Report = { reportId: newReportId(), ...c, createdAt: new Date().toISOString() }
          yield* db.query(
            "insert into reports (report_id, handle, post_slug, reason, details, contact, created_at) values ($1,$2,$3,$4,$5,$6,$7)",
            [report.reportId, c.handle, c.postSlug ?? null, c.reason, c.details, c.contact ?? null, report.createdAt]
          )
          return report
        }),
      listReports: Effect.map(db.query("select * from reports order by created_at desc limit 500"), (rows) => rows.map(reportOf)),
      resolveReport: (id) =>
        Effect.asVoid(db.query("update reports set resolved_at = $2 where report_id = $1 and resolved_at is null", [id, new Date().toISOString()])),
      setTakenDown: (userId, handle, on) =>
        Effect.asVoid(on
          ? db.query("insert into takedowns (user_id, handle, created_at) values ($1,$2,$3) on conflict (user_id) do update set handle = $2", [userId, handle, new Date().toISOString()])
          : db.query("delete from takedowns where user_id = $1", [userId])),
      isTakenDown: (userId) => Effect.map(db.query("select 1 from takedowns where user_id = $1", [userId]), (rows) => rows.length > 0),
      takenDownHandles: Effect.map(db.query("select handle from takedowns"), (rows) => new Set(rows.map((r) => r.handle as string))),
      forgetUser: (userId) => Effect.asVoid(db.query("delete from takedowns where user_id = $1", [userId]))
    })
  })
)
