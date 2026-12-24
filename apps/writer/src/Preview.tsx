import { renderPostPage, THEME_LIST, THEMES } from "@pocketpress/renderer"
import { resolveBlock, type Block, type ThemeId, type Tweaks } from "@pocketpress/schema"
import { useMemo } from "react"

/**
 * The draft as readers would see it: the server's renderer and a real theme, so this is what
 * publishing puts out (the chosen version of each block, alt phrases collapsed). It runs in a
 * sandboxed frame with no scripts and no access to the app, so theme CSS can't leak either way.
 * Switching themes only swaps the page, which is instant.
 */
export const Preview = ({ title, tags, blocks, themeId, onTheme, blogTitle, tweaks, publishedAt, pictures }: {
  title: string
  tags: ReadonlyArray<string>
  blocks: ReadonlyArray<Block>
  themeId: ThemeId
  onTheme: (id: ThemeId) => void
  blogTitle: string
  tweaks?: Tweaks | undefined
  publishedAt?: string | undefined
  /** Addresses the frame can load uploaded pictures from, by image id. */
  pictures?: ReadonlyMap<string, string> | undefined
}) => {
  const html = useMemo(
    () =>
      renderPostPage({
        themeId,
        images: (id) => pictures?.get(id),
        blog: { title: blogTitle, description: "", url: "about:blank#", tweaks },
        post: {
          title: title.trim() || "Untitled", slug: "preview", tags,
          blocks: blocks.map(resolveBlock), publishedAt: publishedAt ?? new Date().toISOString()
        }
      }),
    [themeId, blogTitle, tweaks, title, tags, blocks, publishedAt, pictures]
  )
  return (
    <div className="preview">
      <div className="chips theme-chips" role="radiogroup" aria-label="Theme">
        {THEME_LIST.map((t) => (
          <span key={t.id} className={`chip${t.id === themeId ? " is-active" : ""}`}>
            <button type="button" className="chip-main" role="radio" aria-checked={t.id === themeId} onClick={() => onTheme(t.id)}>
              {t.name}
            </button>
          </span>
        ))}
      </div>
      <iframe className="preview-frame" title="Preview" sandbox="" srcDoc={html} style={{ background: THEMES[themeId].tokens.colors.bg }} />
    </div>
  )
}
