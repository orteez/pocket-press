export interface DiffChunk {
  readonly kind: "same" | "add" | "del"
  readonly text: string
}

const MAX_TOKENS = 280

/**
 * Lightweight word-level diff between `base` (the active version) and `other` (a candidate version).
 * Returns merged chunks of unchanged, added, and removed words so writers can scan what changed at a glance.
 */
export const diffWords = (base: string, other: string): ReadonlyArray<DiffChunk> => {
  if (base === other) return base ? [{ kind: "same", text: base }] : []
  const a = base.match(/\S+|\s+/g) ?? []
  const b = other.match(/\S+|\s+/g) ?? []
  if (a.length === 0) return [{ kind: "add", text: other }]
  if (b.length === 0) return [{ kind: "del", text: base }]
  if (a.length > MAX_TOKENS || b.length > MAX_TOKENS) return [{ kind: "same", text: other }]

  const m = a.length
  const n = b.length
  // Compact flat Int32Array for the LCS DP table.
  const dp = new Int32Array((m + 1) * (n + 1))
  const stride = n + 1
  for (let i = m - 1; i >= 0; i--) {
    const row = i * stride
    const nextRow = (i + 1) * stride
    for (let j = n - 1; j >= 0; j--) {
      dp[row + j] = a[i] === b[j]
        ? dp[nextRow + j + 1]! + 1
        : Math.max(dp[nextRow + j]!, dp[row + j + 1]!)
    }
  }

  const raw: Array<DiffChunk> = []
  let i = 0
  let j = 0
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      raw.push({ kind: "same", text: a[i]! })
      i++
      j++
    } else if (dp[(i + 1) * stride + j]! >= dp[i * stride + j + 1]!) {
      raw.push({ kind: "del", text: a[i]! })
      i++
    } else {
      raw.push({ kind: "add", text: b[j]! })
      j++
    }
  }
  while (i < m) raw.push({ kind: "del", text: a[i++]! })
  while (j < n) raw.push({ kind: "add", text: b[j++]! })

  // Merge adjacent chunks of the same kind.
  const merged: Array<DiffChunk> = []
  for (const chunk of raw) {
    const last = merged[merged.length - 1]
    if (last && last.kind === chunk.kind) {
      merged[merged.length - 1] = { kind: last.kind, text: last.text + chunk.text }
    } else {
      merged.push(chunk)
    }
  }
  return merged
}

const countWords = (text: string) => text.match(/\S+/g)?.length ?? 0

/**
 * Whether the two texts share enough words for marked changes to read well. In a rewrite they
 * alternate between removed and added, and neither version can be read.
 */
export const isLightEdit = (base: string, other: string): boolean => {
  const same = diffWords(base, other).reduce((n, c) => (c.kind === "same" ? n + countWords(c.text) : n), 0)
  return 2 * same >= 0.6 * (countWords(base) + countWords(other))
}
