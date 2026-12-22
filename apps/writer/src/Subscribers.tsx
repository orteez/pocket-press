import type { SubscriberList } from "@pocketpress/schema"
import { useEffect, useState } from "react"
import { api } from "./api.ts"
import { subscribersCsv } from "./export/csv.ts"
import { download } from "./postText.ts"

/** Rows shown on the screen; the export always has them all. */
const SHOWN = 100

/** The blog's email list: who confirmed, and the way to take it elsewhere. */
export const Subscribers = () => {
  const [list, setList] = useState<SubscriberList | null>(null)

  useEffect(() => {
    let live = true
    api.listSubscribers().then((l) => live && setList(l), () => {})
    return () => { live = false }
  }, [])

  if (!list) return null
  const confirmed = list.subscribers.filter((s) => s.status === "confirmed").length
  return (
    <section className="subscriber-list" aria-label="Email subscribers">
      <h2 className="section-title">Email subscribers</h2>
      {list.signUpForm ? (
        <p className="account-note">
          {confirmed === 1 ? "1 subscriber." : `${confirmed.toLocaleString()} subscribers.`}
          {list.pending > 0 && ` ${list.pending.toLocaleString()} waiting to confirm.`}
          {" "}Readers sign up at the end of each post. PocketPress doesn't email them your posts yet.
        </p>
      ) : (
        <p className="account-note">This server can't send email, so your posts have no sign-up form.</p>
      )}
      {list.subscribers.length > 0 && (
        <>
          <ul className="published-list">
            {list.subscribers.slice(0, SHOWN).map((s) => (
              <li key={s.email}>
                <span className="published-title">{s.email}</span>
                <span className="published-meta">
                  {s.status === "confirmed" ? new Date(s.confirmedAt).toLocaleDateString(undefined, { dateStyle: "medium" }) : "Unsubscribed"}
                </span>
              </li>
            ))}
          </ul>
          {list.subscribers.length > SHOWN && <p className="account-note">And {(list.subscribers.length - SHOWN).toLocaleString()} more in the export.</p>}
          <button type="button" className="secondary-btn"
            onClick={() => download(`subscribers-${new Date().toISOString().slice(0, 10)}.csv`, "text/csv", subscribersCsv(list.subscribers))}>Export subscribers (.csv)</button>
        </>
      )}
    </section>
  )
}
