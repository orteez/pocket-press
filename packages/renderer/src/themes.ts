import type { Theme, ThemeId } from "@pocketpress/schema"

/**
 * The built-in themes (README §2.3): design tokens plus a layout. Every page of a theme uses the
 * same markup; the layout picks which stylesheet arranges it. Fonts are system stacks, so pages
 * load no web fonts and stay small.
 */
export type BuiltInTheme = Theme & { readonly id: ThemeId }

export const THEMES: Readonly<Record<ThemeId, BuiltInTheme>> = {
  paper: {
    id: "paper",
    name: "Paper",
    layout: "classic",
    tokens: {
      colors: { bg: "#faf8f5", fg: "#1c1917", muted: "#78716c", line: "#e7e5e4", accent: "#c2410c" },
      fonts: {
        body: `"Iowan Old Style", Charter, "Bitstream Charter", Georgia, serif`,
        heading: `"Iowan Old Style", Charter, "Bitstream Charter", Georgia, serif`,
        mono: `ui-monospace, "SF Mono", Menlo, Consolas, monospace`
      },
      scale: 1.25,
      measure: "36rem",
      spacing: 1.6
    }
  },
  plain: {
    id: "plain",
    name: "Plain",
    layout: "minimal",
    tokens: {
      colors: { bg: "#ffffff", fg: "#111111", muted: "#6b6b6b", line: "#ececec", accent: "#1d4ed8" },
      fonts: {
        body: `system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`,
        heading: `system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`,
        mono: `ui-monospace, "SF Mono", Menlo, Consolas, monospace`
      },
      scale: 1.2,
      measure: "34rem",
      spacing: 1.55
    }
  },
  night: {
    id: "night",
    name: "Night",
    layout: "magazine",
    tokens: {
      colors: { bg: "#15171c", fg: "#e8e6e3", muted: "#9a9a9f", line: "#2a2d35", accent: "#f0a35e" },
      fonts: {
        body: `Charter, "Bitstream Charter", Georgia, serif`,
        heading: `"Avenir Next", Avenir, "Helvetica Neue", system-ui, sans-serif`,
        mono: `ui-monospace, "SF Mono", Menlo, Consolas, monospace`
      },
      scale: 1.333,
      measure: "38rem",
      spacing: 1.65
    }
  }
}

export const THEME_LIST: ReadonlyArray<BuiltInTheme> = Object.values(THEMES)

/** Token values go into CSS as-is, so strip anything that could end a declaration or the style element. */
const safe = (v: string) => v.replace(/[;{}<>\\]/g, "")

const tokenCss = (t: Theme): string => {
  const { colors, fonts, scale, measure, spacing } = t.tokens
  const vars = [
    ...Object.entries(colors).map(([k, v]) => `--c-${safe(k)}:${safe(v)}`),
    `--f-body:${safe(fonts.body)}`, `--f-heading:${safe(fonts.heading)}`, `--f-mono:${safe(fonts.mono)}`,
    `--scale:${scale}`, `--measure:${safe(measure)}`, `--leading:${spacing}`,
    `--h1:calc(1rem * ${scale} * ${scale} * ${scale})`, `--h2:calc(1rem * ${scale} * ${scale})`, `--h3:calc(1rem * ${scale})`
  ]
  return `:root{${vars.join(";")};color-scheme:${t.id === "night" ? "dark" : "light"}}`
}

const base = `
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--c-bg);color:var(--c-fg);font:1.0625rem/var(--leading) var(--f-body)}
.wrap{max-width:var(--measure);margin:0 auto;padding:1.5rem 1.25rem 3rem}
a{color:var(--c-accent)}
.site{display:flex;align-items:baseline;justify-content:space-between;gap:1rem;margin-bottom:2.5rem;font-family:var(--f-heading)}
.site-title{font-weight:700;color:var(--c-fg);text-decoration:none}
.site-feed{font-size:.85rem;color:var(--c-muted)}
h1,h2,h3{font-family:var(--f-heading);line-height:1.2;margin:1.6em 0 .5em}
h1{font-size:var(--h1);margin-top:0}
h2{font-size:var(--h2)}
h3{font-size:var(--h3)}
p,ul,ol,blockquote,figure{margin:0 0 1.1em}
blockquote{margin-left:0;padding-left:1em;border-left:3px solid var(--c-accent);color:var(--c-muted);font-style:italic}
hr{border:0;border-top:1px solid var(--c-line);margin:2em 0}
code{font:.9em var(--f-mono);background:color-mix(in srgb,var(--c-line) 60%,transparent);padding:.1em .3em;border-radius:4px}
img{max-width:100%;height:auto}
figcaption{font-size:.85rem;color:var(--c-muted)}
.meta{color:var(--c-muted);font-size:.85rem;font-family:var(--f-heading);margin:-.25rem 0 2rem}
.tags{display:flex;flex-wrap:wrap;gap:.4rem;list-style:none;padding:0;margin:2.5rem 0 0;font-family:var(--f-heading);font-size:.85rem}
.tags a{display:inline-block;padding:.15rem .6rem;border:1px solid var(--c-line);border-radius:999px;text-decoration:none;color:var(--c-muted)}
.posts{list-style:none;padding:0;margin:0}
.posts li{margin:0 0 1.75rem}
.post-link{font-family:var(--f-heading);font-weight:650;font-size:var(--h3);color:var(--c-fg);text-decoration:none}
.posts p{margin:.3rem 0 0;color:var(--c-muted)}
.posts time{display:block;font-size:.8rem;color:var(--c-muted);font-family:var(--f-heading)}
.lede{color:var(--c-muted);margin:0 0 2.5rem}
.series-note{margin:0 0 1.25rem;font:.85rem var(--f-heading);color:var(--c-muted)}
.series-note a{color:var(--c-accent)}
.series-nav{display:flex;justify-content:space-between;gap:1rem;margin:2.5rem 0 0;padding:1rem 0 0;border-top:1px solid var(--c-line);font:.9rem var(--f-heading)}
.series-nav a{text-decoration:none;display:block}
.series-nav small{display:block;color:var(--c-muted);font-size:.75rem}
.series-nav .next{margin-left:auto;text-align:right}
.series-list{list-style:none;padding:0;margin:0 0 2.5rem}
.series-list li{margin:0 0 1rem}
.series-list a{font-family:var(--f-heading);font-weight:650;color:var(--c-fg);text-decoration:none}
.series-list span{display:block;font-size:.85rem;color:var(--c-muted)}
h2.section{font-size:var(--h3);margin:2rem 0 1rem}
.empty{color:var(--c-muted)}
.pager{display:flex;justify-content:space-between;gap:1rem;margin:2rem 0 0;font:.9rem var(--f-heading);color:var(--c-muted)}
.pager a{color:var(--c-accent)}
.subscribe{margin:3rem 0 0;padding-top:1.25rem;border-top:1px solid var(--c-line);font-family:var(--f-heading)}
.subscribe label{display:block;font-weight:650;margin-bottom:.5rem}
.subscribe div{display:flex;flex-wrap:wrap;gap:.5rem}
.subscribe input,.subscribe button{font:inherit;font-size:1rem;min-height:44px;padding:.5rem .8rem;border-radius:10px}
.subscribe input{flex:1;min-width:12rem;border:1px solid var(--c-line);background:transparent;color:inherit}
.subscribe button{border:0;background:var(--c-accent);color:var(--c-bg);font-weight:650}
.subscribe .hp{position:absolute;left:-9999px}
.subscribe p{margin:.5rem 0 0;font-size:.8rem;color:var(--c-muted)}
.foot{margin-top:4rem;padding-top:1rem;border-top:1px solid var(--c-line);font:.8rem var(--f-heading);color:var(--c-muted)}
.foot a{color:inherit}
`

const layouts: Record<Theme["layout"], string> = {
  // Centered column, date under the title.
  classic: `
.site{justify-content:center;flex-direction:column;align-items:center;text-align:center;gap:.25rem}
.site-title{font-size:1.15rem}
article>h1,.index>h1{text-align:center}
article>.meta{text-align:center}
`,
  // Left aligned, compact, dates beside titles on the index.
  minimal: `
.site-title{font-size:1rem}
.posts li{display:grid;grid-template-columns:6.5rem 1fr;gap:.75rem;margin-bottom:1rem}
.posts time{order:-1;padding-top:.2rem}
.posts p{display:none}
.post-link{font-size:1rem}
h1{font-size:var(--h2)}
`,
  // Big type, cards on the index.
  magazine: `
.site-title{font-size:1.3rem;letter-spacing:-.01em}
h1{font-size:calc(var(--h1) * 1.1);letter-spacing:-.02em}
.posts li{padding:1.1rem 1.2rem;border:1px solid var(--c-line);border-radius:14px;background:color-mix(in srgb,var(--c-fg) 3%,transparent)}
.post-link{font-size:var(--h2)}
`
}

const cache = new Map<ThemeId, string>()

/**
 * The whole stylesheet for a theme's pages. Inlined in every page (one request per page); the
 * server allows exactly this text in its CSP by hash, so it must be used byte for byte.
 */
export const themeCss = (id: ThemeId): string => {
  let css = cache.get(id)
  if (css === undefined) {
    const theme = THEMES[id]
    css = (tokenCss(theme) + base + layouts[theme.layout]).replace(/\n/g, "")
    cache.set(id, css)
  }
  return css
}
