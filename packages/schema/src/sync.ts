import { MAX_VARIANTS, type Block, type Variant } from "./content.ts"
import { activeVariant } from "./variants.ts"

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

  // Already there, formatting and links included: nothing to add. Same words with different
  // formatting count as a different version, so bold or a link added on one device survives.
  const incoming = activeVariant(op.block)
  const incomingKey = stableJson(incoming.content)
  if (server.variants.some((v) => stableJson(v.content) === incomingKey)) {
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

/** Block identity for merging: the local `rev` counts keystrokes and isn't compared. */
/** JSON with keys sorted and undefined dropped, so equal values built in different places match. */
const stableJson = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(stableJson).join(",")}]`
  : v !== null && typeof v === "object"
    ? `{${Object.keys(v).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`).join(",")}}`
    : JSON.stringify(v)

/** A block's content as a string, ignoring its rev and key order: equal strings, same block. */
export const blockKey = (b: Block): string => stableJson({ ...b, rev: 0 })

const same = (a: Block | undefined, b: Block | undefined): boolean =>
  a === b || (a !== undefined && b !== undefined && blockKey(a) === blockKey(b))

/**
 * Three-way merge of one post's blocks: `base` is what both sides last agreed on, `local` this
 * device's blocks, `remote` the server's. Nothing either side wrote is lost:
 *
 * - a block changed on one side takes that side's version;
 * - a block changed on both sides goes through `applyBlockOp`, so the local text is kept as
 *   another version and the block asks the writer to pick (or nothing is added if the text
 *   is already there);
 * - a block deleted on one side and untouched on the other is deleted; deleted on one side
 *   but edited on the other, it is kept;
 * - order follows the server unless this device reordered, added or deleted blocks, in which
 *   case it follows this device, with the server's new blocks placed after their neighbour.
 *
 * Revs come from `remote`, so the result can be pushed against the server as it is now.
 */
export const mergeBlocks = (
  base: ReadonlyArray<Block>,
  local: ReadonlyArray<Block>,
  remote: ReadonlyArray<Block>,
  now: string
): Array<Block> => {
  const baseById = new Map(base.map((b) => [b.id, b]))
  const localById = new Map(local.map((b) => [b.id, b]))
  const remoteById = new Map(remote.map((b) => [b.id, b]))

  const pick = (id: string): Block | undefined => {
    const b = baseById.get(id)
    const l = localById.get(id)
    const r = remoteById.get(id)
    // Not here: new on the server, or deleted here (kept only if the server changed it since).
    if (!l) return r && (!b || !same(r, b)) ? r : undefined
    if (!r) return !b || !same(l, b) ? l : undefined // deleted there (or new here): keep only if edited here / new
    if (same(l, r)) return r
    if (b && same(l, b)) return r
    if (b && same(r, b)) return { ...l, rev: r.rev }
    // Both changed (or both new with the same id): keep the server's, add ours as a version.
    const merged = applyBlockOp(r, { opId: `merge_${now}`, blockId: id, baseRev: r.rev - 1, block: l }, now).block
    return { ...merged, rev: r.rev }
  }

  const localOrderUnchanged =
    local.length === base.length && local.every((b, i) => base[i]!.id === b.id)

  let ids: Array<string>
  if (localOrderUnchanged) {
    // Follow the server; blocks it deleted but this device edited stay where they were.
    ids = remote.map((b) => b.id)
    base.forEach((b, i) => {
      if (!remoteById.has(b.id) && !ids.includes(b.id)) {
        const before = base.slice(0, i).reverse().find((p) => ids.includes(p.id))
        ids.splice(before ? ids.indexOf(before.id) + 1 : 0, 0, b.id)
      }
    })
  } else {
    // Follow this device; insert blocks the server added after their server-side neighbour.
    ids = local.map((b) => b.id)
    remote.forEach((b, i) => {
      if (ids.includes(b.id)) return
      const known = baseById.get(b.id)
      if (known && same(known, b)) return
      const before = remote.slice(0, i).reverse().find((p) => ids.includes(p.id))
      ids.splice(before ? ids.indexOf(before.id) + 1 : 0, 0, b.id)
    })
  }
  return ids.flatMap((id) => {
    const b = pick(id)
    return b ? [b] : []
  })
}
