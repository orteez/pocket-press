/**
 * Short random ids. Uses getRandomValues rather than randomUUID because randomUUID is
 * missing in insecure contexts, which is exactly how a phone hits the dev server on a LAN.
 */
export const newId = (prefix = ""): string => {
  const bytes = new Uint8Array(9)
  crypto.getRandomValues(bytes)
  let s = ""
  for (const b of bytes) s += (b % 36).toString(36)
  return prefix + s
}

export const nowIso = (): string => new Date().toISOString()
