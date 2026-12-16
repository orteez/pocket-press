import type { Series } from "@pocketpress/schema"
import { useEffect, useState } from "react"
import { api, PublishProblem } from "./api.ts"
import { undoable } from "./Toast.tsx"

/** Rename or delete the blog's series. New ones are made from a post's publish sheet. */
export const SeriesManager = () => {
  const [stored, setSeries] = useState<ReadonlyArray<Series> | null>(null)
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set())
  const series = stored && hidden.size > 0 ? stored.filter((s) => !hidden.has(s.seriesId)) : stored
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    api.listSeries().then(setSeries, () => setSeries([]))
  }, [])

  if (series === null || series.length === 0) return null

  const fail = (err: unknown) => setError(err instanceof PublishProblem ? err.message : "Couldn't reach the server. Try again.")
  const rename = async (s: Series) => {
    const title = (drafts[s.seriesId] ?? s.title).trim()
    if (!title || title === s.title) return
    try {
      const saved = await api.saveSeries(s.seriesId, { title, description: s.description })
      setSeries((all) => all?.map((x) => (x.seriesId === s.seriesId ? saved : x)) ?? null)
      setError(null)
    } catch (err) {
      fail(err)
    }
  }
  /** Gone at once; the server only deletes it once the Undo runs out. */
  const remove = (s: Series) => {
    const show = () => setHidden((h) => new Set([...h].filter((x) => x !== s.seriesId)))
    setHidden((h) => new Set(h).add(s.seriesId))
    undoable({
      key: s.seriesId,
      message: `Series “${s.title}” deleted`,
      undo: show,
      commit: async () => {
        try {
          await api.deleteSeries(s.seriesId)
          setSeries((all) => all?.filter((x) => x.seriesId !== s.seriesId) ?? null)
          setError(null)
        } catch (err) {
          fail(err)
        }
        show()
      }
    })
  }

  return (
    <section className="series-manager" aria-label="Series">
      <h2>Series</h2>
      <p className="field-hint">Add a post to a series when you publish it.</p>
      {series.map((s) => (
        <form key={s.seriesId} className="series-row" onSubmit={(e) => {
          e.preventDefault()
          void rename(s)
        }}>
          <input aria-label={`Title of ${s.title}`} maxLength={80} value={drafts[s.seriesId] ?? s.title}
            onChange={(e) => setDrafts({ ...drafts, [s.seriesId]: e.target.value })} onBlur={() => void rename(s)} />
          <span className="series-count">{s.postCount} live</span>
          <button type="button" className="link-btn" onClick={() => remove(s)}>Delete</button>
        </form>
      ))}
      {error && <p className="form-error" role="alert">{error}</p>}
    </section>
  )
}
