import { Data, Result } from "effect"
import { MAX_VARIANTS, type Block, type Mark, type ResolvedBlock, type TextRun, type Variant } from "./content.ts"

export class VariantLimitReached extends Data.TaggedError("VariantLimitReached")<{
  readonly blockId: string
  readonly variants: ReadonlyArray<Variant>
}> {}

export const activeVariant = (block: Block): Variant =>
  block.variants.find((v) => v.id === block.activeId) ?? block.variants[0]!

/**
 * Add a variant to a block. At the cap, fails with `VariantLimitReached` so the UI
 * can ask which one to drop (README §2.2) instead of silently discarding one.
 */
export const addVariant = (
  block: Block,
  variant: Variant,
  options: { readonly activate?: boolean } = {}
): Result.Result<Block, VariantLimitReached> => {
  if (block.variants.length >= MAX_VARIANTS) {
    return Result.fail(new VariantLimitReached({ blockId: block.id, variants: block.variants }))
  }
  return Result.succeed({
    ...block,
    variants: [...block.variants, variant],
    activeId: options.activate ? variant.id : block.activeId,
    rev: block.rev + 1
  })
}

/** Drop a variant. The last remaining variant can't be dropped. */
export const dropVariant = (block: Block, variantId: string): Block => {
  if (block.variants.length <= 1) return block
  const variants = block.variants.filter((v) => v.id !== variantId)
  if (variants.length === block.variants.length) return block
  return {
    ...block,
    variants,
    activeId: block.activeId === variantId ? variants[0]!.id : block.activeId,
    rev: block.rev + 1
  }
}

/** Cycle the active variant by `step` (+1 = next, -1 = previous), wrapping around. */
export const cycleVariant = (block: Block, step: number): Block => {
  const n = block.variants.length
  if (n <= 1) return block
  const i = block.variants.findIndex((v) => v.id === block.activeId)
  const next = block.variants[(((Math.max(i, 0) + step) % n) + n) % n]!
  return { ...block, activeId: next.id, rev: block.rev + 1 }
}

/** Collapse `alt` marks to plain text runs holding their active option. */
export const resolveRuns = (runs: ReadonlyArray<TextRun>): Array<TextRun> =>
  runs.map((run) => {
    const marks = (run.marks ?? []).filter((m): m is Exclude<Mark, { type: "alt" }> => m.type !== "alt")
    return marks.length > 0 ? { text: run.text, marks } : { text: run.text }
  })

/** The content that gets snapshotted into an immutable revision on publish. */
export const resolveBlock = (block: Block): ResolvedBlock => {
  const base = { id: block.id, type: block.type, content: resolveRuns(activeVariant(block).content) }
  return block.attrs ? { ...base, attrs: block.attrs } : base
}

/**
 * After publish: optionally prune AI variants the writer didn't choose.
 * Human variants are never pruned.
 */
export const pruneUnchosenAi = (block: Block): Block => {
  const variants = block.variants.filter((v) => v.id === block.activeId || v.source === "human")
  return variants.length === block.variants.length ? block : { ...block, variants }
}

export const plainText = (runs: ReadonlyArray<TextRun>): string => runs.map((r) => r.text).join("")
