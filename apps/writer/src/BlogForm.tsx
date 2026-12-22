import { DEFAULT_THEME, isHandleFormat, isValidHandle, RESERVED_HANDLES, type Blog, type BlogSettings, type ThemeId } from "@pocketpress/schema"
import { useEffect, useState } from "react"
import { api, PublishProblem } from "./api.ts"
import { AccentPicker } from "./AccentPicker.tsx"
import { ThemePicker } from "./ThemePicker.tsx"

/** A first guess at a handle from the writer's email: "Amy.Lee+blog@x.com" -> "amylee". */
export const suggestHandle = (email: string): string => {
  const base = (email.split("@")[0] ?? "").split("+")[0]!.toLowerCase().replace(/[^a-z0-9-]+/g, "").replace(/-+/g, "-").replace(/^-|-$/g, "")
  const guess = base.length >= 3 ? base.slice(0, 30).replace(/-$/, "") : `${base || "my"}-blog`
  // "test@…" and "writer@…" would suggest words kept for the service itself.
  return RESERVED_HANDLES.has(guess) ? `${guess.slice(0, 25).replace(/-$/, "")}-blog` : guess
}

/**
 * The blog's name, address and look. `compact` (inside the publish sheet) asks only for what's
 * needed to publish; the rest can be changed later from the blog screen.
 */
export const BlogForm = ({ blog, email, compact = false, onSaved }: {
  blog: Blog | null
  email: string
  compact?: boolean
  onSaved: (blog: Blog) => void
}) => {
  const [handle, setHandle] = useState(blog?.handle ?? suggestHandle(email))
  const [title, setTitle] = useState(blog?.title ?? "")
  const [description, setDescription] = useState(blog?.description ?? "")
  const [themeId, setThemeId] = useState<ThemeId>(blog?.themeId ?? DEFAULT_THEME)
  const [accent, setAccent] = useState(blog?.tweaks?.accent)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  // Admins can take the names kept for the service (like “docs”); the server decides in the end.
  const [admin, setAdmin] = useState(false)
  useEffect(() => {
    let live = true
    api.isAdmin().then((a) => live && setAdmin(a), () => {})
    return () => { live = false }
  }, [])

  const cleanHandle = handle.trim().toLowerCase()
  // The address the blog already has stays fine even if it's a reserved name.
  const handleOk = isValidHandle(cleanHandle, { admin }) || (cleanHandle === blog?.handle && isHandleFormat(cleanHandle))
  const handleProblem = handleOk || cleanHandle === ""
    ? null
    : isHandleFormat(cleanHandle) && RESERVED_HANDLES.has(cleanHandle) ? `“${cleanHandle}” is kept for the service. Try another.`
    : "Use 3 to 30 lowercase letters, digits or single dashes."

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!handleOk) {
      setError("The address needs 3 to 30 lowercase letters, digits or single dashes, and can't be a reserved word like “www”.")
      return
    }
    setSaving(true)
    setError(null)
    const settings: BlogSettings = {
      handle: cleanHandle, title: title.trim() || cleanHandle, description: description.trim(), themeId,
      tweaks: accent ? { accent } : {}
    }
    try {
      onSaved(await api.saveBlog(settings))
    } catch (err) {
      setError(err instanceof PublishProblem ? err.message : "Couldn't save. Check your connection and try again.")
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="blog-form" onSubmit={(e) => void save(e)}>
      <label className="field">
        Blog name
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="My blog" maxLength={80} />
      </label>
      <label className="field">
        Address
        <input value={handle} onChange={(e) => setHandle(e.target.value.toLowerCase().replace(/\s+/g, "-"))}
          autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={30} aria-invalid={!handleOk} />
        {handleProblem
          ? <span className="field-hint is-error" role="alert">{handleProblem}</span>
          : <span className="field-hint">{blog && blog.handle !== cleanHandle ? "Changing it moves the blog: old links stop working." : "Lowercase letters, digits and dashes."}</span>}
      </label>
      {!compact && (
        <>
          <label className="field">
            About (optional)
            <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="One line for the top of your blog" maxLength={280} />
          </label>
          <ThemePicker value={themeId} onChange={(id) => id && setThemeId(id)} blogTitle={title || cleanHandle} blogDescription={description} />
          <AccentPicker value={accent} onChange={setAccent} themeId={themeId} />
        </>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      <button type="submit" className="primary-btn" disabled={saving}>{saving ? "Saving…" : blog ? "Save" : "Create blog"}</button>
    </form>
  )
}
