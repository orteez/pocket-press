import type { Subscriber } from "@pocketpress/schema"

const cell = (value: string) => `"${value.replace(/"/g, '""')}"`

/** The email list as a spreadsheet reads it. Sign-ups refuse addresses that would be read as a formula. */
export const subscribersCsv = (subscribers: ReadonlyArray<Subscriber>): string =>
  [["email", "status", "confirmed_at", "unsubscribed_at"], ...subscribers.map((s) => [s.email, s.status, s.confirmedAt, s.unsubscribedAt ?? ""])]
    .map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n"
