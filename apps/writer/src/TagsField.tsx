import { MAX_TAGS, normalizeTag, normalizeTags, tagSlug } from "@pocketpress/schema"
import { useState } from "react"

/**
 * A post's tags under its title: chips to remove, and a small field to add. Enter or a comma
 * adds what's typed; so does leaving the field, so nothing typed is lost.
 */
export const TagsField = ({ tags, onChange }: { tags: ReadonlyArray<string>; onChange: (tags: ReadonlyArray<string>) => void }) => {
  const [draft, setDraft] = useState("")
  const full = tags.length >= MAX_TAGS

  const commit = (text: string) => {
    const added = text.split(",").map(normalizeTag).filter(Boolean)
    setDraft("")
    if (added.length > 0) onChange(normalizeTags([...tags, ...added]))
  }

  return (
    <div className="tags-field">
      <ul className="tag-chips" aria-label="Tags">
        {tags.map((t) => (
          <li key={tagSlug(t)} className="tag-chip">
            <span>#{t}</span>
            <button type="button" aria-label={`Remove tag ${t}`} onClick={() => onChange(tags.filter((x) => x !== t))}>×</button>
          </li>
        ))}
      </ul>
      {!full && (
        <input
          className="tag-input" value={draft} aria-label="Add a tag" tabIndex={-1} enterKeyHint="done" autoCapitalize="none"
          placeholder={tags.length === 0 ? "+ Add tags" : "+ Tag"}
          onChange={(e) => {
            const v = e.target.value
            if (v.includes(",")) commit(v)
            else setDraft(v)
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault()
              commit(draft)
            } else if (e.key === "Backspace" && draft === "" && tags.length > 0) {
              onChange(tags.slice(0, -1))
            }
          }}
          onBlur={() => commit(draft)}
        />
      )}
    </div>
  )
}
