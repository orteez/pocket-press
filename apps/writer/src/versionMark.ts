import { lsGet, lsSet } from "./safeStorage.ts"

/** How the editor marks a block that has versions. A choice for this device, like haptics. */
export const VERSION_MARKS = [
  { id: "count", title: "Count", hint: "A small number after the text. Tap it for the versions." },
  { id: "line", title: "Edge line", hint: "A thin line beside the block." },
  { id: "segments", title: "Segments", hint: "A short bar for each version, under the block." },
  { id: "none", title: "Nothing", hint: "A clean page. The toolbar shows the count for the block you're in." }
] as const

export type VersionMark = (typeof VERSION_MARKS)[number]["id"]

const KEY = "pp.versionMark"

export const versionMark = (): VersionMark => {
  const stored = lsGet(KEY)
  return VERSION_MARKS.find((m) => m.id === stored)?.id ?? "count"
}

export const setVersionMark = (mark: VersionMark): void => {
  lsSet(KEY, mark)
}
