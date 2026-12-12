import { MAX_VARIANTS, type Block, type Variant } from "./content.ts"
import { activeVariant, plainText } from "./variants.ts"

export interface BlockOp {
  /** Client-generated id; makes the op idempotent. */
  readonly opId: string
  readonly blockId: string
  readonly baseRev: number
  readonly block: Block
}

export type ApplyResult =
  | { readonly _tag: "Accepted"; readonly block: Block }
  | { readonly _tag: "Conflict"; readonly block: Block }
  | { readonly _tag: "Unchanged"; readonly block: Block }

/**
 * The per-block conflict rule (README §6). Pure: the server wraps it in a transaction.
 *
 * - baseRev === server.rev: accept the incoming block, rev + 1.
 * - baseRev < server.rev: keep the server block, add the incoming active variant as a new
 *   `human` variant and flag the block so the writer picks one. No CRDT needed.
 *
 * If the block is already at the variant cap, the oldest non-active AI variant makes room;
 * failing that, the incoming text replaces the oldest non-active variant. The writer's
 * incoming words are never dropped.
 */
export const applyBlockOp = (server: Block | undefined, op: BlockOp, now: string): ApplyResult => {
  if (server === undefined) return { _tag: "Accepted", block: { ...op.block, rev: 1 } }
  if (op.baseRev === server.rev) {
    return { _tag: "Accepted", block: { ...op.block, rev: server.rev + 1 } }
  }

  const incoming = activeVariant(op.block)
  if (server.variants.some((v) => plainText(v.content) === plainText(incoming.content))) {
    return { _tag: "Unchanged", block: server }
  }

  const added: Variant = { id: `${incoming.id}~${op.opId}`, content: incoming.content, source: "human", createdAt: now }
  let variants = server.variants
  if (variants.length >= MAX_VARIANTS) {
    const victim =
      variants.find((v) => v.source === "ai" && v.id !== server.activeId) ??
      variants.find((v) => v.id !== server.activeId)!
    variants = variants.filter((v) => v !== victim)
  }
  return {
    _tag: "Conflict",
    block: { ...server, variants: [...variants, added], rev: server.rev + 1, conflict: true }
  }
}
