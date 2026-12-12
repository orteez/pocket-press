import { Schema } from "effect"

/** Hard cap on alternatives a single block may hold (README §2.2). */
export const MAX_VARIANTS = 5

export const Source = Schema.Literals(["human", "ai"])
export type Source = typeof Source.Type

export const AiMode = Schema.Literals([
  "synonyms", "tone", "punchier",
  "rephrase", "simplify", "grammar",
  "tighten", "expand", "reorder"
])
export type AiMode = typeof AiMode.Type

/** Inline marks. `alt` carries inline variant options; the run's text is the active option. */
export const Mark = Schema.Union([
  Schema.Struct({ type: Schema.Literal("bold") }),
  Schema.Struct({ type: Schema.Literal("italic") }),
  Schema.Struct({ type: Schema.Literal("code") }),
  Schema.Struct({ type: Schema.Literal("link"), href: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("alt"),
    altId: Schema.String,
    options: Schema.Array(Schema.String).check(Schema.isMinLength(1)),
    activeIndex: Schema.Number.check(Schema.isInt())
  })
])
export type Mark = typeof Mark.Type

export const TextRun = Schema.Struct({
  text: Schema.String,
  marks: Schema.optional(Schema.Array(Mark))
})
export type TextRun = typeof TextRun.Type

export const Variant = Schema.Struct({
  id: Schema.String,
  content: Schema.Array(TextRun),
  source: Source,
  mode: Schema.optional(AiMode),
  stale: Schema.optional(Schema.Boolean),
  createdAt: Schema.String // ISO timestamp
})
export type Variant = typeof Variant.Type

export const BlockType = Schema.Literals([
  "paragraph", "heading", "quote", "list", "image", "divider"
])
export type BlockType = typeof BlockType.Type

export const Block = Schema.Struct({
  id: Schema.String,
  type: BlockType,
  attrs: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  variants: Schema.Array(Variant).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(MAX_VARIANTS)
  ),
  activeId: Schema.String,
  /** Increases on every edit to this block. */
  rev: Schema.Number.check(Schema.isInt()),
  /** Set when a sync conflict added a variant the writer should look at. */
  conflict: Schema.optional(Schema.Boolean)
})
export type Block = typeof Block.Type

export const Post = Schema.Struct({
  id: Schema.String,
  blogId: Schema.String,
  title: Schema.String,
  slug: Schema.String,
  themeOverride: Schema.optional(Schema.String),
  blocks: Schema.Array(Block),
  status: Schema.Literals(["draft", "published"]),
  publishedRevisionId: Schema.optional(Schema.String)
})
export type Post = typeof Post.Type

/** A published block: just the resolved active content, no alternatives. */
export const ResolvedBlock = Schema.Struct({
  id: Schema.String,
  type: BlockType,
  attrs: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  content: Schema.Array(TextRun)
})
export type ResolvedBlock = typeof ResolvedBlock.Type

export const ThemeTokens = Schema.Struct({
  colors: Schema.Record(Schema.String, Schema.String),
  fonts: Schema.Struct({ body: Schema.String, heading: Schema.String, mono: Schema.String }),
  scale: Schema.Number, // type scale ratio, e.g. 1.25
  measure: Schema.String, // max line length, e.g. "65ch"
  spacing: Schema.Number
})
export type ThemeTokens = typeof ThemeTokens.Type

export const Theme = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  layout: Schema.Literals(["classic", "minimal", "magazine"]),
  tokens: ThemeTokens
})
export type Theme = typeof Theme.Type
