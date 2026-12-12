import { resolveBlock, type Block, type ResolvedBlock, type TextRun } from "@pocketpress/schema"
import type { ReactNode } from "react"

// Stand-in for packages/renderer (build step 4): shows what publishing would snapshot,
// i.e. only the active variant of each block with alt spans collapsed.
const Runs = ({ runs }: { runs: ReadonlyArray<TextRun> }) => (
  <>
    {runs.map((r, i) => {
      let el: ReactNode = r.text
      for (const m of r.marks ?? []) {
        if (m.type === "bold") el = <strong>{el}</strong>
        else if (m.type === "italic") el = <em>{el}</em>
        else if (m.type === "code") el = <code>{el}</code>
        else if (m.type === "link") el = <a href={m.href}>{el}</a>
      }
      return <span key={i}>{el}</span>
    })}
  </>
)

const BlockView = ({ b }: { b: ResolvedBlock }) => {
  switch (b.type) {
    case "heading": return b.attrs?.level === 3 ? <h3><Runs runs={b.content} /></h3> : <h2><Runs runs={b.content} /></h2>
    case "quote": return <blockquote><Runs runs={b.content} /></blockquote>
    case "divider": return <hr />
    default: return b.content.length ? <p><Runs runs={b.content} /></p> : null
  }
}

export const Preview = ({ title, blocks }: { title: string; blocks: ReadonlyArray<Block> }) => (
  <article className="preview">
    {title && <h1>{title}</h1>}
    {blocks.map(resolveBlock).map((b) => <BlockView key={b.id} b={b} />)}
  </article>
)
