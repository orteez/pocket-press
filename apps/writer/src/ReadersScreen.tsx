import { NO_SOURCE, OTHER_SOURCE, VIEW_DAYS_SHOWN, type ReaderCounts, type SourceViews } from "@pocketpress/schema"
import { useEffect, useState } from "react"
import { api } from "./api.ts"

type Load = { kind: "loading" } | { kind: "offline" } | { kind: "ready"; counts: ReaderCounts }

/** Counts are approximate anyway: over 1,000 they're shown to two figures. */
const rounded = (n: number) => {
  if (n <= 1000) return n.toLocaleString("en-US")
  const unit = 10 ** (String(n).length - 2)
  return (Math.round(n / unit) * unit).toLocaleString("en-US")
}
const nameOf = (source: string) => (source === NO_SOURCE ? "Direct or unknown" : source === OTHER_SOURCE ? "Other sites" : source)
const dayName = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" })

/** Site names come from strangers: plain text, never links. */
const Sources = ({ sources }: { sources: ReadonlyArray<SourceViews> }) => (
  <ul aria-label="Where readers came from">
    {sources.map((s) => <li key={s.source} className="count-row"><span>{nameOf(s.source)}</span><span>{rounded(s.views)}</span></li>)}
  </ul>
)

/** How often the writer's posts were opened. Its own screen on purpose: numbers never sit next to the writing. */
export const ReadersScreen = ({ onBack }: { onBack: () => void }) => {
  const [load, setLoad] = useState<Load>({ kind: "loading" })
  const fetchCounts = () => {
    setLoad({ kind: "loading" })
    api.readerCounts().then((counts) => setLoad({ kind: "ready", counts }), () => setLoad({ kind: "offline" }))
  }
  useEffect(fetchCounts, [])

  return (
    <div className="app">
      <div className="chrome">
        <header className="topbar">
          <button type="button" className="back-btn" onClick={onBack}>‹ Blog</button>
        </header>
      </div>
      <main className="page blog-settings readers">
        <h1>Readers</h1>
        {load.kind === "loading" ? <p className="loading-note">Loading…</p>
        : load.kind === "offline" ? (
          <>
            <p className="lede">Reader counts need a connection.</p>
            <button type="button" className="secondary-btn" onClick={fetchCounts}>Try again</button>
          </>
        ) : (
          <>
            <p className="readers-total">
              {load.counts.total === 0
                ? `No views in the last ${VIEW_DAYS_SHOWN} days.`
                : `About ${rounded(load.counts.total)} ${load.counts.total === 1 ? "view" : "views"} in the last ${VIEW_DAYS_SHOWN} days.`}
            </p>
            <p className="lede">Counted without cookies or scripts. Obvious bots are left out; your own visits are counted, because your blog can't tell it's you. Days are in UTC.</p>
            {load.counts.total > 0 && (
              <>
                <h2>Posts</h2>
                <ul aria-label="Posts">
                  {load.counts.posts.map((p) => (
                    <li key={p.postId}>
                      <details>
                        <summary><span>{p.title}</span><span>{rounded(p.views)}</span></summary>
                        <Sources sources={p.sources} />
                        <ul aria-label="By day">
                          {p.days.map((d) => <li key={d.day}><span>{dayName(d.day)}</span><span>{rounded(d.views)}</span></li>)}
                        </ul>
                      </details>
                    </li>
                  ))}
                </ul>
                <h2>Where readers came from</h2>
                <Sources sources={load.counts.sources} />
              </>
            )}
          </>
        )}
      </main>
    </div>
  )
}
