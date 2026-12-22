import { readableAccent, THEMES, THEME_LIST } from "@pocketpress/renderer"
import type { ThemeId } from "@pocketpress/schema"

const SWATCHES = [
  { name: "Red", colour: "#b91c1c" },
  { name: "Orange", colour: "#c2410c" },
  { name: "Green", colour: "#15803d" },
  { name: "Teal", colour: "#0f766e" },
  { name: "Blue", colour: "#1d4ed8" },
  { name: "Purple", colour: "#7e22ce" },
  { name: "Pink", colour: "#be185d" }
]

/**
 * The colour of links and quote marks on the blog. The same choice serves light and dark themes,
 * so where one couldn't be read the renderer uses another shade, and this says which.
 */
export const AccentPicker = ({ value, onChange, themeId }: {
  value: string | undefined
  onChange: (accent: string | undefined) => void
  /** The blog's theme, which the sample is drawn in. */
  themeId: ThemeId
}) => {
  const { colors } = THEMES[themeId].tokens
  const shown = value ? readableAccent(themeId, value) : colors.accent!
  const adjusted = value ? THEME_LIST.filter((t) => readableAccent(t.id, value) !== value.toLowerCase()).map((t) => t.name) : []
  return (
    <div className="field">
      Accent colour
      <div className="accent-row" role="radiogroup" aria-label="Accent colour">
        <button type="button" className="accent-swatch accent-own" role="radio" aria-checked={value === undefined} onClick={() => onChange(undefined)}>
          Theme's own
        </button>
        {SWATCHES.map((s) => (
          <button key={s.colour} type="button" className="accent-swatch" style={{ background: s.colour }} role="radio"
            aria-checked={value === s.colour} aria-label={s.name} onClick={() => onChange(s.colour)} />
        ))}
        <input type="color" className="accent-custom" aria-label="Another colour" value={value ?? colors.accent}
          onChange={(e) => onChange(e.target.value)} />
      </div>
      <div className="accent-sample" style={{ background: colors.bg, color: colors.fg }}>
        Readers see <u style={{ color: shown }}>links like this</u>.
      </div>
      {adjusted.length > 0 && (
        <span className="field-hint" role="status">
          Too faint to read on {adjusted.join(" and ")}, so {adjusted.length > 1 ? "those themes use" : "that theme uses"} another shade of it.
        </span>
      )}
    </div>
  )
}
