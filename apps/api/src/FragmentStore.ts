import { MAX_FRAGMENTS_PER_ACCOUNT, quotaExceeded, type Fragment, type FragmentPayload, type QuotaExceeded } from "@pocketpress/schema"
import { Context, Effect, Layer } from "effect"

export interface FragmentStoreShape {
  /** The owner's fragments, newest first. */
  readonly list: (ownerId: string) => Effect.Effect<ReadonlyArray<Fragment>>
  /**
   * Create or update one of the owner's fragments; the later `updatedAt` wins. Returns what is
   * stored. An id that belongs to someone else is left alone and treated as a new fragment would
   * be refused: the caller gets their own payload back, unsaved.
   */
  readonly save: (ownerId: string, fragmentId: string, payload: FragmentPayload) => Effect.Effect<Fragment, QuotaExceeded>
  /** Delete one of the owner's fragments. Missing (or someone else's) is a no-op. */
  readonly remove: (ownerId: string, fragmentId: string) => Effect.Effect<void>
  /** Every fragment this owner has: the account is being deleted. */
  readonly purge: (ownerId: string) => Effect.Effect<void>
}

/** The inbox. In memory for now, like posts: lost when a test-mode server restarts. */
export class FragmentStore extends Context.Service<FragmentStore, FragmentStoreShape>()("pocketpress/FragmentStore") {
  static readonly layerMemory = Layer.sync(FragmentStore, () => {
    const fragments = new Map<string, { ownerId: string; fragment: Fragment }>()
    return FragmentStore.of({
      list: (ownerId) =>
        Effect.sync(() =>
          [...fragments.values()].filter((e) => e.ownerId === ownerId).map((e) => e.fragment)
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        ),
      save: (ownerId, fragmentId, payload) =>
        Effect.suspend((): Effect.Effect<Fragment, QuotaExceeded> => {
          const incoming: Fragment = { fragmentId, ...payload }
          const existing = fragments.get(fragmentId)
          if (existing && existing.ownerId !== ownerId) return Effect.succeed(incoming)
          if (!existing) {
            let mine = 0
            for (const f of fragments.values()) if (f.ownerId === ownerId) mine++
            if (mine >= MAX_FRAGMENTS_PER_ACCOUNT) return Effect.fail(quotaExceeded("fragments"))
          }
          if (existing && existing.fragment.updatedAt > payload.updatedAt) return Effect.succeed(existing.fragment)
          // Keep the original creation time: it orders the inbox.
          const stored = existing ? { ...incoming, createdAt: existing.fragment.createdAt } : incoming
          fragments.set(fragmentId, { ownerId, fragment: stored })
          return Effect.succeed(stored)
        }),
      remove: (ownerId, fragmentId) =>
        Effect.sync(() => {
          if (fragments.get(fragmentId)?.ownerId === ownerId) fragments.delete(fragmentId)
        }),
      purge: (ownerId) =>
        Effect.sync(() => {
          for (const [id, e] of fragments) if (e.ownerId === ownerId) fragments.delete(id)
        })
    })
  })
}
