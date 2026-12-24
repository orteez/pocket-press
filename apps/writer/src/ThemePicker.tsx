import { renderIndexPage, THEMES, THEME_LIST } from "@pocketpress/renderer"
import type { ThemeId } from "@pocketpress/schema"
import { useDeferredValue, useLayoutEffect, useMemo, useRef } from "react"

const SAMPLE = [
  { title: "Notes from a slow morning", slug: "a", publishedAt: "2026-12-10T08:00:00.000Z", excerpt: "I used to treat mornings as a race. Coffee, inbox, calendar." },
  { title: "What the kettle taught me", slug: "b", publishedAt: "2026-12-03T08:00:00.000Z", excerpt: "Nothing is so urgent that it can't wait for the kettle." },
  { title: "Small things, written down", slug: "c", publishedAt: "2026-11-24T08:00:00.000Z", excerpt: "A list of things worth keeping." }
]
const PAGE_WIDTH = 360
const PAGE_HEIGHT = 500
const SCALE = 0.4

/**
 * What each theme looks like, shown as the real thing: the blog's home page rendered by the same
 * code that serves it, at phone width and shrunk to a card. The frames are sandboxed (no scripts)
 * and don't take taps; a button over each card does.
 */
export const ThemePicker = ({ value, onChange, blogTitle, blogDescription = "", inherit, label = "Theme" }: {
  value: ThemeId | null
  onChange: (id: ThemeId | null) => void
  /** Shown as the blog's name in the previews. */
  blogTitle: string
  blogDescription?: string
  /** For a per-post choice: the blog's own theme, offered as "Blog's (Name)". */
  inherit?: ThemeId
  label?: string
}) => {
  // Typing a name shouldn't redraw three pages per keystroke.
  const title = useDeferredValue(blogTitle.trim() || "Your blog")
  const description = useDeferredValue(blogDescription.trim())
  const options: ReadonlyArray<{ id: ThemeId | null; theme: ThemeId; name: string }> = [
    ...(inherit ? [{ id: null, theme: inherit, name: `Blog's (${THEMES[inherit].name})` }] : []),
    ...THEME_LIST.map((t) => ({ id: t.id as ThemeId | null, theme: t.id, name: t.name }))
  ]
  // Open on the chosen card, even when it's past the right edge. Only the row scrolls, not the page.
  const row = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const cards = row.current
    const chosen = cards?.querySelector(".is-active")
    if (!cards || !chosen) return
    const past = chosen.getBoundingClientRect().right - cards.getBoundingClientRect().right
    if (past > 0) cards.scrollLeft = past + parseFloat(getComputedStyle(cards).scrollPaddingRight)
  }, [])
  return (
    <div className="field" role="radiogroup" aria-label={label}>
      {label}
      <div className="theme-cards" ref={row}>
        {options.map((o) => (
          <ThemeCard key={o.id ?? "inherit"} selected={o.id === value} name={o.name} theme={o.theme} title={title} description={description}
            onPick={() => onChange(o.id)} />
        ))}
      </div>
    </div>
  )
}

const ThemeCard = ({ selected, name, theme, title, description, onPick }: {
  selected: boolean; name: string; theme: ThemeId; title: string; description: string; onPick: () => void
}) => {
  const html = useMemo(
    () => renderIndexPage({ themeId: theme, blog: { title, description, url: "about:blank#" }, posts: SAMPLE }),
    [theme, title, description]
  )
  return (
    <div className={`theme-card${selected ? " is-active" : ""}`}>
      <div className="theme-card-page" aria-hidden="true">
        <iframe title="" tabIndex={-1} sandbox="" loading="lazy" srcDoc={html} width={PAGE_WIDTH} height={PAGE_HEIGHT}
          style={{ transform: `scale(${SCALE})`, background: THEMES[theme].tokens.colors.bg }} />
      </div>
      <span className="theme-card-name">{name}</span>
      <button type="button" className="theme-card-hit" role="radio" aria-checked={selected} aria-label={name} onClick={onPick} />
    </div>
  )
}
