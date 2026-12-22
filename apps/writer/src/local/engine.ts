import { newId, nowIso } from "@pocketpress/editor/ids"
import {
  MAX_OPS_PER_SYNC, mergeBlocks, sameTags, type Block, type Fragment, type FragmentPayload, type PostDraft, type PostSummary, type ServerStatus, type StorageKind, type SyncRequest,
  type SyncResponse
} from "@pocketpress/schema"
import { backoffDelay, classify, postProblem, type Failure } from "./resilience.ts"
import {
  canonical, fragmentFromServer, fragmentUnsynced, fromServer, hasUnsyncedChanges, neverSynced,
  type LocalStore, type PostRecord, type Synced
} from "./store.ts"

/** The parts of the API the engine needs; tests pass a fake. */
export interface SyncApi {
  status(): Promise<ServerStatus>
  listPosts(): Promise<ReadonlyArray<PostSummary>>
  getPost(postId: string): Promise<PostDraft | null>
  sync(postId: string, payload: SyncRequest): Promise<SyncResponse>
  removePost(postId: string): Promise<void>
  listFragments(): Promise<ReadonlyArray<Fragment>>
  saveFragment(fragmentId: string, payload: FragmentPayload): Promise<Fragment>
  removeFragment(fragmentId: string): Promise<void>
}

/** Never start automatic syncs closer together than this. */
const MIN_GAP_MS = 1000
/**
 * Sending many posts at once (after an import): past a burst, one every PACE_MS, about 400 a minute.
 * The server allows 600 writes a minute, so what the writer types meanwhile still gets through.
 */
const PACE_BURST = 50
const PACE_MS = 150
/** After this many posts, a sync that was asked for meanwhile starts over with the post being written first. */
const YIELD_EVERY = 20
/** How long an item the server refused is left alone if it isn't edited. */
const PARK_MS = 30 * 60_000

export type Connection = "connecting" | "online" | "offline"

export interface EngineStatus {
  readonly connection: Connection
  /** Which store the server uses; "memory" means server copies vanish on restart. */
  readonly storage: StorageKind | null
  /** The server was started with local-testing shortcuts on (DEV_TOOLS=1). */
  readonly devTools: boolean
  /** This server can give AI writing help. */
  readonly ai: boolean
  /** Where this server keeps pictures. Undefined: not known yet, or it keeps none. */
  readonly images?: string | undefined
  /** A sync is under way. */
  readonly syncing: boolean
  /** How many items the server refuses for good (or sent back unreadable): they stay here, the rest syncs. */
  readonly refused: number
  /** Server's reason for refusing an item (e.g. account quota), when one was given. */
  readonly refusedReason?: string | undefined
  /** The server asked us to slow down (429 / SlowDown) and we're waiting it out. */
  readonly slowDown: boolean
  /** This device is out of storage: changes can't be kept. */
  readonly storageFull: boolean
}

export interface Seed {
  readonly title: string
  readonly blocks: ReadonlyArray<Block>
}

/** The server said the account is full (QuotaProblem in api.ts). */
const isRefusal = (error: unknown) => (error as { refused?: unknown } | null)?.refused === true
const isSlowDown = (error: unknown): boolean => {
  const e = error as { _tag?: unknown; reason?: { response?: { status?: unknown } }; response?: { status?: unknown } } | null
  if (!e || typeof e !== "object") return false
  if (e._tag === "SlowDown") return true
  return (e.reason?.response?.status ?? e.response?.status) === 429
}

/** The blocks the server had when last confirmed, rebuilt from their canonical JSON. */
const syncedBlocks = (s: Synced): Array<Block> =>
  s.order.flatMap((id) => {
    const json = s.blocks[id]
    return json ? [{ ...(JSON.parse(json) as Block), rev: s.revs[id] ?? 0 }] : []
  })

/**
 * Keeps every post on this device in step with the server, from the LocalStore:
 * pushes changes (the per-block conflict rule on the server, a three-way merge here), downloads
 * posts so they're all available offline, retries deletes, and re-uploads after a test-mode
 * server lost its memory. One cycle at a time; `kick()` asks for another.
 */
export class SyncEngine {
  status: EngineStatus = { connection: "connecting", storage: null, devTools: false, ai: false, syncing: false, refused: 0, slowDown: false, storageFull: false }
  private listeners = new Set<(s: EngineStatus) => void>()
  private running: Promise<void> | null = null
  private again = false
  private failures = 0
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private kickTimer: ReturnType<typeof setTimeout> | undefined
  private disposed = false
  // -- Being a good client (see resilience.ts): items the server refuses, and when we may call again.
  /** Items parked after a permanent refusal, by what was refused; retried when the item changes or after PARK_MS. */
  private readonly parked = new Map<string, { readonly signature: string; readonly at: number; readonly reason?: string }>()
  /** Automatic syncs wait until then (the server said `Retry-After`, or we are backing off). */
  private blockedUntil = 0
  private lastStart = 0
  /** The post being written: it is sent before any others that are waiting. */
  private first: string | undefined
  /** Posts sent since this sync started, and when the last one was. */
  private sent = 0
  private lastSent = 0

  constructor(
    private readonly store: LocalStore,
    private readonly api: SyncApi,
    private readonly options: { readonly seed?: Seed; /** God mode: only ever pull. */ readonly readOnly?: boolean } = {}
  ) {}

  subscribe(f: (s: EngineStatus) => void): () => void {
    this.listeners.add(f)
    return () => this.listeners.delete(f)
  }
  private set(patch: Partial<EngineStatus>) {
    this.status = { ...this.status, ...patch }
    for (const f of this.listeners) f(this.status)
  }

  /**
   * Ask for a sync soon. Calls within `delayMs` coalesce. Automatic: it waits out a `Retry-After`
   * or a back-off, and starts at most once a second. `syncNow()` is the "now, really" version.
   * `first` is a post that goes before the others.
   */
  kick(delayMs = 0, first?: string) {
    if (this.disposed) return
    if (first) this.first = first
    clearTimeout(this.kickTimer)
    const now = Date.now()
    const wait = Math.max(delayMs, this.blockedUntil - now, this.lastStart + MIN_GAP_MS - now)
    this.kickTimer = setTimeout(() => void this.syncNow(), wait)
  }

  /** Run a sync now, or once more after the one under way. Never rejects. */
  syncNow(): Promise<void> {
    if (this.disposed) return Promise.resolve()
    if (this.running) {
      this.again = true
      return this.running
    }
    this.running = (async () => {
      this.lastStart = Date.now()
      this.sent = 0
      this.set({ syncing: true })
      try {
        do {
          this.again = false
          await this.cycle()
        } while (this.again && !this.disposed)
        this.failures = 0
        this.blockedUntil = 0
        clearTimeout(this.retryTimer)
        this.set({ connection: "online", slowDown: false, storageFull: false })
      } catch (error) {
        this.failures++
        const failure = classify(error)
        this.set({ connection: "offline", slowDown: isSlowDown(error), ...(failure.kind === "storageFull" ? { storageFull: true } : {}) })
        // Back off with jitter (2 s doubling to 5 min), or as long as the server asked.
        // Coming online or back to the app retries sooner.
        const wait = Math.max(backoffDelay(this.failures), failure.kind === "retry" ? failure.afterMs ?? 0 : 0)
        this.blockedUntil = Date.now() + wait
        clearTimeout(this.retryTimer)
        if (!this.disposed) this.retryTimer = setTimeout(() => void this.syncNow(), wait)
      } finally {
        this.set({ syncing: false })
        this.running = null
      }
    })()
    return this.running
  }

  /** The post from this device, or else from the server. Undefined when neither has it. */
  async ensurePost(postId: string): Promise<PostRecord | undefined> {
    const local = await this.store.get(postId)
    if (local) return local
    const status = await this.api.status()
    const remote = await this.api.getPost(postId)
    if (!remote) return undefined
    const record = fromServer(remote, status.startedAt)
    await this.store.update(postId, (cur) => cur ?? record)
    return this.store.get(postId)
  }

  // ---- Items the server refuses ----
  // One post (or fragment) the server will never take (400, 413, 422, a quota...) must not stop
  // the others, and must not be sent again and again. It is parked under a signature of what was
  // refused; edits change the signature and earn one more try, and so does time (PARK_MS).

  private syncParkedStatus() {
    let refusedReason: string | undefined
    for (const p of this.parked.values()) {
      if (p.reason) { refusedReason = p.reason; break }
    }
    this.set({ refused: this.parked.size, refusedReason })
  }
  private isParked(key: string, signature: string): boolean {
    const p = this.parked.get(key)
    if (!p) return false
    if (p.signature === signature && Date.now() - p.at < PARK_MS) return true
    this.parked.delete(key)
    this.syncParkedStatus()
    return false
  }
  /** Items that no longer exist here need no parking. */
  private async forgetGone() {
    if (this.parked.size === 0) return
    const alive = new Set([...(await this.store.all()).map((r) => r.postId), ...(await this.store.allFragments()).map((f) => f.fragmentId)])
    for (const key of [...this.parked.keys()]) if (!alive.has(key.split(" ")[1]!) && !key.startsWith("get ")) this.parked.delete(key)
    this.syncParkedStatus()
  }
  private parkFor(key: string, signature: string, reason?: string) {
    this.parked.set(key, { signature, at: Date.now(), ...(reason ? { reason } : {}) })
    this.syncParkedStatus()
  }
  /** True (and parked) when the failure is about this item rather than the server being unavailable. */
  private park(key: string, signature: string, error: unknown): boolean {
    const f: Failure = classify(error)
    // A refusal because the account is full carries `refused` rather than a status.
    if (f.kind !== "refused" && f.kind !== "garbage" && !isRefusal(error)) return false
    const reason = isRefusal(error) && error instanceof Error && error.message ? error.message : undefined
    this.parkFor(key, signature, reason)
    return true
  }

  dispose() {
    this.disposed = true
    clearTimeout(this.retryTimer)
    clearTimeout(this.kickTimer)
    this.listeners.clear()
  }

  private async cycle() {
    const status = await this.api.status()
    this.set({ storage: status.storage, devTools: status.devTools === true, ai: status.ai === true, images: status.images })
    const epoch = status.startedAt
    // Pull first: local edits get merged with the server's before they're sent, and posts the
    // server lost or deleted are sorted out before anything is pushed to them.
    await this.pull(epoch, status.storage)
    // One post the server refuses (too long a title, say) must not hold back the others: carry on
    // past it, and report the first failure at the end so the cycle is retried.
    let failure: { readonly error: unknown } | undefined
    // Looking at someone else's account (god mode): never send anything.
    if (this.options.readOnly) {
      await this.pullFragments(epoch, status.storage)
      return
    }
    // Oldest first, so other devices list them in the same order; the post being written before all.
    const { first } = this
    this.first = undefined
    const records = (await this.store.all()).sort((a, b) =>
      Number(b.postId === first) - Number(a.postId === first) || String(a.updatedAt).localeCompare(String(b.updatedAt)))
    let inRow = 0
    for (const record of records) {
      if (this.disposed) return
      // Refused for good as it stands: wait until it's edited (the signature changes).
      if (this.isParked(`push ${record.postId}`, record.updatedAt)) continue
      try {
        if (!(await this.push(record.postId, epoch))) continue
        // Something was edited meanwhile: don't make it wait for the whole queue.
        if (++inRow >= YIELD_EVERY && this.again) break
      } catch (error) {
        // Asked to slow down: sending the rest would only be refused too.
        if (isSlowDown(error)) throw error
        if (!this.park(`push ${record.postId}`, record.updatedAt, error)) failure ??= { error }
      }
    }
    await this.pullFragments(epoch, status.storage)
    await this.pushFragments(epoch).catch((error) => { if (!isRefusal(error)) throw error })
    await this.forgetGone()
    if (failure) throw failure.error
  }

  /**
   * Fragments: the whole inbox comes down each time (it's small). The later edit wins; one
   * edited here and not yet sent stays until it is.
   */
  private async pullFragments(epoch: string, storage: StorageKind) {
    const remote = await this.api.listFragments()
    const onServer = new Set(remote.map((f) => f.fragmentId))
    for (const f of remote) {
      await this.store.updateFragment(f.fragmentId, (cur) => {
        if (cur?.deleted) return undefined
        if (!cur || !fragmentUnsynced(cur) || f.updatedAt > cur.updatedAt) return fragmentFromServer(f, epoch)
        if (cur.synced.serverEpoch === epoch && cur.synced.updatedAt === f.updatedAt) return undefined
        return { ...cur, synced: { updatedAt: f.updatedAt, serverEpoch: epoch } }
      })
    }
    for (const local of await this.store.allFragments()) {
      if (onServer.has(local.fragmentId) || local.synced.serverEpoch === null) continue
      const wiped = storage === "memory" && local.synced.serverEpoch !== epoch
      await this.store.updateFragment(local.fragmentId, (cur) => {
        if (!cur) return undefined
        // A delete that already happened on the server: nothing left to do.
        if (cur.deleted) return null
        // Wiped test server, or edited here since: send it again. Otherwise deleted elsewhere.
        return wiped || fragmentUnsynced(cur) ? { ...cur, synced: { updatedAt: null, serverEpoch: null } } : null
      })
    }
  }

  private async pushFragments(epoch: string) {
    for (const f of await this.store.allFragments()) {
      if (!fragmentUnsynced(f)) continue
      if (this.isParked(`fragment ${f.fragmentId}`, f.updatedAt)) continue
      let stored: Fragment
      try {
        if (f.deleted) {
          await this.api.removeFragment(f.fragmentId)
          await this.store.updateFragment(f.fragmentId, (cur) => (cur?.deleted ? null : undefined))
          continue
        }
        stored = await this.api.saveFragment(f.fragmentId, { text: f.text, createdAt: f.createdAt, updatedAt: f.updatedAt, usedIn: f.usedIn })
      } catch (error) {
        if (this.park(`fragment ${f.fragmentId}`, f.updatedAt, error)) continue
        throw error
      }
      await this.store.updateFragment(f.fragmentId, (cur) => {
        // Deleted here while it was being sent (a never-sent one is dropped outright): the server
        // has it now, so leave a tombstone for the next cycle to delete it there too.
        if (!cur) return { ...f, deleted: true, synced: { updatedAt: stored.updatedAt, serverEpoch: epoch } }
        if (cur.deleted) return undefined
        // Typed into again while sending: keep that, it goes next time.
        if (cur.updatedAt !== f.updatedAt && cur.updatedAt > stored.updatedAt) return { ...cur, synced: { updatedAt: stored.updatedAt, serverEpoch: epoch } }
        return fragmentFromServer(stored, epoch)
      })
    }
  }

  /** Wait for this post's turn when many are being sent. */
  private async pace() {
    const wait = this.sent++ < PACE_BURST ? 0 : this.lastSent + PACE_MS - Date.now()
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
    this.lastSent = Date.now()
  }

  /** Send one post's unconfirmed changes. False when there was nothing to send. */
  private async push(postId: string, epoch: string): Promise<boolean> {
    const waiting = await this.store.getAny(postId)
    if (!waiting || !hasUnsyncedChanges(waiting)) return false
    await this.pace()
    // Read again: it may have been edited while it waited.
    const record = await this.store.getAny(postId)
    if (!record || this.disposed) return false

    if (record.deleted) {
      await this.api.removePost(postId)
      await this.store.update(postId, (cur) => (cur?.deleted ? null : undefined))
      return true
    }

    if (!hasUnsyncedChanges(record)) return false

    const { synced } = record
    const sent = new Map<string, Block>()
    const ops = record.blocks.flatMap((b) => {
      if (synced.blocks[b.id] === canonical(b)) return []
      sent.set(b.id, b)
      return [{ opId: newId("op_"), blockId: b.id, baseRev: synced.revs[b.id] ?? 0, block: b }]
    })
    const order = record.blocks.map((b) => b.id)
    const title = record.title
    const titleChanged = title !== synced.title
    const tags = record.tags ?? []
    const tagsChanged = !sameTags(tags, synced.tags ?? undefined)
    const archived = record.archived ?? false
    const archivedChanged = archived !== (synced.archived ?? false)
    // The server takes at most MAX_OPS_PER_SYNC ops a request: a long post goes in batches. Each
    // batch carries the full order (the server ignores ids it doesn't have yet); the title, tags
    // and archive flag ride on the first.
    const meta = { ...(titleChanged ? { title } : {}), ...(tagsChanged ? { tags } : {}), ...(archivedChanged ? { archived } : {}) }
    const batches = Math.max(1, Math.ceil(ops.length / MAX_OPS_PER_SYNC))
    const results: SyncResponse["results"][number][] = []
    let post: SyncResponse["post"] | undefined
    for (let i = 0; i < batches; i++) {
      const res = await this.api.sync(postId, { order, ops: ops.slice(i * MAX_OPS_PER_SYNC, (i + 1) * MAX_OPS_PER_SYNC), ...(i === 0 ? meta : {}) })
      results.push(...res.results)
      post = res.post
    }
    if (!post) return true
    // The server's version goes up by one per sync that changed something. If it moved by
    // exactly that and everything was accepted, the server now holds just what we have, so
    // remember its version and skip downloading our own push. Anything else means another
    // device wrote too: keep the old version so the next pull fetches the post.
    const before = synced.remoteVersion ?? 0
    const ownVersion = batches === 1 && results.every((r) => r.status === "Accepted") && (post.version === before + 1 || post.version === synced.remoteVersion)
    const remoteVersion = ownVersion ? post.version : synced.remoteVersion

    const now = nowIso()
    await this.store.update(postId, (cur) => {
      // Deleted here while this was on its way (a never-sent post is dropped outright): the server
      // has it now, so leave a tombstone for the next cycle to delete it there too.
      if (!cur) return { postId, title: "", blocks: [], updatedAt: now, synced: { ...neverSynced, serverEpoch: epoch }, deleted: true }
      if (cur.deleted) return undefined
      const revs: Record<string, number> = {}
      const blocks: Record<string, string> = {}
      for (const id of order) {
        if (synced.revs[id] !== undefined) revs[id] = synced.revs[id]
        if (synced.blocks[id] !== undefined) blocks[id] = synced.blocks[id]
      }
      let current = cur.blocks
      for (const r of results) {
        revs[r.block.id] = r.block.rev
        blocks[r.block.id] = canonical(r.block)
        const mine = sent.get(r.block.id)
        const here = current.find((b) => b.id === r.block.id)
        if (r.status !== "Accepted" && mine && here) {
          // The server kept another device's version: merge it with whatever is here now
          // (just the server's block if nothing was typed since sending).
          const merged = mergeBlocks([mine], [here], [r.block], now)[0] ?? r.block
          current = current.map((b) => (b.id === merged.id ? merged : b))
        }
      }
      return {
        ...cur,
        blocks: current,
        synced: {
          revs, blocks, order, title: titleChanged ? title : synced.title, tags: tagsChanged ? tags : synced.tags ?? [], archived: archivedChanged ? archived : synced.archived ?? false, remoteVersion, serverEpoch: epoch }
      }
    })
    return true
  }

  /** Download what changed on the server; drop posts deleted elsewhere. */
  private async pull(epoch: string, storage: StorageKind) {
    const summaries = await this.api.listPosts()
    const onServer = new Set(summaries.map((s) => s.postId))
    const records = new Map((await this.store.all()).map((r) => [r.postId, r]))
    const now = nowIso()

    for (const summary of summaries) {
      const known = records.get(summary.postId)
      if (known?.deleted) continue
      if (known && known.synced.remoteVersion === summary.version && known.synced.serverEpoch === epoch) continue
      if (this.isParked(`get ${summary.postId}`, String(summary.version))) continue
      let remote: PostDraft | null
      try {
        remote = await this.api.getPost(summary.postId)
      } catch (error) {
        if (this.park(`get ${summary.postId}`, String(summary.version), error)) continue
        throw error
      }
      if (!remote) continue
      // Not something the server we know would send (too big, or damaged): leave it out rather than choke on it.
      const problem = postProblem(remote)
      if (problem) {
        this.parkFor(`get ${summary.postId}`, String(summary.version))
        continue
      }
      const incoming = fromServer(remote, epoch)
      await this.store.update(summary.postId, (cur) => {
        if (cur?.deleted) return undefined
        if (!cur || !hasUnsyncedChanges(cur)) return incoming
        // Edited here meanwhile: merge, and the next push sends the result.
        const blocks = mergeBlocks(syncedBlocks(cur.synced), cur.blocks, remote.blocks, now)
        const title = cur.title === (cur.synced.title ?? "") ? remote.title : cur.title
        const tags = sameTags(cur.tags, cur.synced.tags ?? undefined) ? remote.tags : cur.tags ?? []
        const archived = (cur.archived ?? false) === (cur.synced.archived ?? false) ? remote.archived ?? false : cur.archived ?? false
        return { ...cur, title, tags, archived, blocks, synced: incoming.synced }
      })
    }

    for (const record of records.values()) {
      if (record.deleted || onServer.has(record.postId) || record.synced.serverEpoch === null) continue
      const wiped = storage === "memory" && record.synced.serverEpoch !== epoch
      // A test-mode server that restarted lost everything: upload afresh. Otherwise it was
      // deleted on another device: keep it only if it was edited here since, and send it back.
      await this.store.update(record.postId, (cur) =>
        !cur || cur.deleted ? undefined : wiped || hasUnsyncedChanges(cur) ? { ...cur, synced: neverSynced } : null
      )
    }

    await this.seedOnce(summaries.length)
  }

  /** Very first run on this account and device, with nothing anywhere: add the demo post. */
  private async seedOnce(serverCount: number) {
    const { seed } = this.options
    if (!seed || (await this.store.getMeta<boolean>("seeded"))) return
    const anyLocal = (await this.store.all()).length > 0
    if (serverCount === 0 && !anyLocal) {
      const postId = newId("p_")
      await this.api.sync(postId, {
        title: seed.title,
        order: seed.blocks.map((b) => b.id),
        ops: seed.blocks.map((b) => ({ opId: newId("op_"), blockId: b.id, baseRev: 0, block: b }))
      })
      this.again = true // download it on the next pass
    }
    await this.store.setMeta("seeded", true)
  }
}
