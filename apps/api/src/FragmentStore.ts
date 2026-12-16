import type { Fragment, FragmentPayload } from "@pocketpress/schema"
import { Context, Effect, Layer } from "effect"

export interface FragmentStoreShape {
  /** The owner's fragments, newest first. */
  readonly list: (ownerId: string) => Effect.Effect<ReadonlyArray<Fragment>>
  /**
   * Create or update one of the owner's fragments; the later `updatedAt` wins. Returns what is
   * stored. An id that belongs to someone else is left alone and treated as a new fragment would
   * be refused: the caller gets their own payload back, unsaved.
   */
  readonly save: (ownerId: string, fragmentId: string, payload: FragmentPayload) => Effect.Effect<Fragment>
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
        Effect.sync(() => {
          const incoming: Fragment = { fragmentId, ...payload }
          const existing = fragments.get(fragmentId)
          if (existing && existing.ownerId !== ownerId) return incoming
          if (existing && existing.fragment.updatedAt > payload.updatedAt) return existing.fragment
          // Keep the original creation time: it orders the inbox.
          const stored = existing ? { ...incoming, createdAt: existing.fragment.createdAt } : incoming
          fragments.set(fragmentId, { ownerId, fragment: stored })
          return stored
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
