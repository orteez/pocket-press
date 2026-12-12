import { Block } from "@pocketpress/schema"
import { Exit, Schema } from "effect"
import { seedBlocks } from "./seed.ts"

// Spike-only persistence. Step 3 replaces this with IndexedDB and a durable sync queue.
const KEY = "pp.spike.blocks.v1"
const decode = Schema.decodeUnknownExit(Schema.Array(Block))

export const loadBlocks = (): ReadonlyArray<Block> => {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return seedBlocks
    const exit = decode(JSON.parse(raw))
    return Exit.isSuccess(exit) && exit.value.length > 0 ? exit.value : seedBlocks
  } catch {
    return seedBlocks
  }
}

export const saveBlocks = (blocks: ReadonlyArray<Block>): void => {
  try {
    localStorage.setItem(KEY, JSON.stringify(blocks))
  } catch {
    /* quota or private mode: the spike just keeps going */
  }
}

export const clearBlocks = (): void => localStorage.removeItem(KEY)
