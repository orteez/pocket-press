import { blocksToDoc, docToBlocks, INTERNAL, newId } from "@pocketpress/editor"
import type { Block, PostDraft, StorageKind } from "@pocketpress/schema"
import type { Editor } from "@tiptap/core"
import { api } from "./api.ts"
import { loadSyncState, saveBlocks, saveSyncState, type SyncState } from "./storage.ts"

export type Connection = "connecting" | "online" | "offline"

export interface SyncStatus {
  connection: Connection
  /** Which store the server uses; "memory" means server copies vanish on restart. */
  storage: StorageKind | null
  pending: boolean
}

/** Block identity for sync purposes. The local `rev` counts keystrokes and isn't compared. */
const canonical = (b: Block): string => JSON.stringify({ ...b, rev: 0 })

/**
 * Keeps one post in step with the server using the per-block conflict rule (README §6).
 * Spike-level: in memory and localStorage. Step 3 moves the outgoing queue to IndexedDB.
 */
export class Syncer {
  private state: SyncState
  private inFlight = false
  private again = false
  private retryTimer: number | undefined
  status: SyncStatus = { connection: "connecting", storage: null, pending: false }
  /** The server's updatedAt for this post, once loaded. */
  remoteUpdatedAt: string | null = null

  constructor(
    private readonly postId: string,
    private readonly editor: Editor,
    private readonly onStatus: (s: SyncStatus) => void,
    /** False when this device has no copy of the post yet (opened from the list or a link). */
    private readonly hasLocalCopy: boolean,
    private readonly title: { get: () => string; set: (title: string) => void }
  ) {
    this.state = loadSyncState(postId)
  }

  private set(patch: Partial<SyncStatus>) {
    this.status = { ...this.status, ...patch }
    this.onStatus(this.status)
  }

  /** On open: push edits made while away, then adopt the server's copy. */
  async start(): Promise<void> {
    try {
      const status = await api.status()
      this.set({ storage: status.storage })
      const remote = await api.getPost(this.postId)
      if (!remote) {
        // New post, or the in-memory server restarted and lost it: this device re-uploads.
        this.state = { revs: {}, synced: {} }
      } else if (!this.hasLocalCopy) {
        // First time on this device: take the server's draft, never push a placeholder over it.
        this.adopt(remote)
      }
      await this.flush()
      const fresh = await api.getPost(this.postId)
      // Take other devices' changes, unless the writer has already typed something new:
      // adopting now would overwrite it. The next push sends those edits instead.
      if (fresh && !this.hasUnsyncedEdits()) this.adopt(fresh)
      this.set({ connection: "online" })
    } catch {
      this.offline()
    }
  }

  /** Call after local edits (debounced by the caller). */
  async flush(): Promise<void> {
    if (this.inFlight) {
      this.again = true
      return
    }
    this.inFlight = true
    try {
      do {
        this.again = false
        await this.pushOnce()
      } while (this.again)
      this.set({ connection: "online", pending: false })
    } catch {
      this.offline()
    } finally {
      this.inFlight = false
    }
  }

  private async pushOnce() {
    const blocks = docToBlocks(this.editor.state.doc)
    const sent = new Map<string, string>()
    const ops = blocks.flatMap((b) => {
      const c = canonical(b)
      if (this.state.synced[b.id] === c) return []
      sent.set(b.id, c)
      return [{ opId: newId("op_"), blockId: b.id, baseRev: this.state.revs[b.id] ?? 0, block: b }]
    })
    const order = blocks.map((b) => b.id)
    const known = Object.keys(this.state.synced)
    const reordered = known.length !== order.length || known.some((id) => !order.includes(id))
    const title = this.title.get()
    const titleChanged = title !== this.state.title
    if (ops.length === 0 && !reordered && !titleChanged) return
    this.set({ pending: true })

    const { results } = await api.sync(this.postId, { order, ops, ...(titleChanged ? { title } : {}) })

    const synced: Record<string, string> = {}
    const revs: Record<string, number> = {}
    for (const id of order) {
      if (this.state.synced[id] !== undefined) synced[id] = this.state.synced[id]
      if (this.state.revs[id] !== undefined) revs[id] = this.state.revs[id]
    }
    for (const r of results) {
      revs[r.block.id] = r.block.rev
      if (r.status === "Conflict") {
        // Another device changed this block: the server kept both versions. Show them,
        // unless the writer has typed more since we sent (the next push will conflict again).
        if (this.replaceIfUnchanged(r.block, sent.get(r.block.id))) synced[r.block.id] = canonical(r.block)
      } else {
        synced[r.block.id] = sent.get(r.block.id) ?? canonical(r.block)
      }
    }
    const syncedTitle = titleChanged ? title : this.state.title
    this.state = syncedTitle === undefined ? { revs, synced } : { revs, synced, title: syncedTitle }
    saveSyncState(this.postId, this.state)
  }

  /** True when the editor or title differs from what was last confirmed with the server. */
  private hasUnsyncedEdits(): boolean {
    if (this.title.get() !== (this.state.title ?? "")) return true
    const blocks = docToBlocks(this.editor.state.doc)
    if (blocks.length !== Object.keys(this.state.synced).length) return true
    return blocks.some((b) => this.state.synced[b.id] !== canonical(b))
  }

  /** Replace the editor content and title with the server's copy. */
  private adopt(post: PostDraft) {
    const blocks = post.blocks
    this.remoteUpdatedAt = post.updatedAt
    if (this.title.get() !== post.title) this.title.set(post.title)
    const local = docToBlocks(this.editor.state.doc)
    const same = local.length === blocks.length && local.every((b, i) => canonical(b) === canonical(blocks[i]!))
    this.state = {
      revs: Object.fromEntries(blocks.map((b) => [b.id, b.rev])),
      synced: Object.fromEntries(blocks.map((b) => [b.id, canonical(b)])),
      title: post.title
    }
    saveSyncState(this.postId, this.state)
    if (same || blocks.length === 0) return
    this.editor.commands.setContent(blocksToDoc(blocks), { emitUpdate: false })
    saveBlocks(this.postId, blocks)
  }

  private replaceIfUnchanged(block: Block, sentCanonical: string | undefined): boolean {
    const { state } = this.editor
    let pos = -1
    state.doc.forEach((n, p) => {
      if (n.attrs.blockId === block.id) pos = p
    })
    if (pos < 0) return false
    const node = state.doc.nodeAt(pos)!
    const current = docToBlocks(state.doc.type.create(null, node)).at(0)
    if (!current || canonical(current) !== sentCanonical) return false
    const replacement = state.schema.nodeFromJSON(blocksToDoc([block]).content![0]!)
    this.editor.view.dispatch(
      state.tr.replaceWith(pos, pos + node.nodeSize, replacement).setMeta(INTERNAL, true).setMeta("addToHistory", false)
    )
    return true
  }

  private offline() {
    this.set({ connection: "offline", pending: false })
    window.clearTimeout(this.retryTimer)
    this.retryTimer = window.setTimeout(() => void this.flush(), 5000)
  }

  dispose() {
    window.clearTimeout(this.retryTimer)
  }
}
