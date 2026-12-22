import { crc32 } from "../export/zip.ts"

/** A reason the writer can read for not importing something. */
export class ImportProblem extends Error {}

export interface ZipEntry {
  /** The path inside the zip. Only ever used as a name: nothing is written to a path. */
  readonly name: string
  /** Bytes once unpacked, as the zip claims. `read` never gives more. */
  readonly size: number
  readonly read: () => Promise<Uint8Array>
}

const MAX_ENTRIES = 20_000
const MAX_DIRECTORY = 16 * 1024 * 1024

const damaged = () => new ImportProblem("The zip file is damaged. Try making it again.")
const bytesOf = async (b: Blob) => new Uint8Array(await b.arrayBuffer())
const viewOf = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength)

export const looksLikeZip = async (file: Blob): Promise<boolean> => {
  const b = await bytesOf(file.slice(0, 4))
  return b[0] === 0x50 && b[1] === 0x4b && (b[2] === 3 || b[2] === 5)
}

/** Unpack, stopping as soon as there is more than the zip said there would be. */
const inflate = async (packed: Blob, size: number): Promise<Uint8Array> => {
  let reader: ReadableStreamDefaultReader<Uint8Array>
  try {
    reader = packed.stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader()
  } catch {
    throw new ImportProblem("This browser can't unpack zip files. Unpack it first, then choose the .md files.")
  }
  const out = new Uint8Array(size)
  let n = 0
  for (;;) {
    const { done, value } = await reader.read().catch(() => { throw damaged() })
    if (done) break
    if (n + value.length > size) {
      void reader.cancel().catch(() => {})
      throw damaged()
    }
    out.set(value, n)
    n += value.length
  }
  if (n !== size) throw damaged()
  return out
}

/** The files in a zip, from its directory. Only the parts asked for are read, so a large zip isn't loaded whole. */
export const openZip = async (file: Blob): Promise<Array<ZipEntry>> => {
  // The directory's place is in a record at the very end, before a comment of at most 65,535 bytes.
  const from = Math.max(0, file.size - 65_557)
  const tail = await bytesOf(file.slice(from))
  const t = viewOf(tail)
  let e = tail.length - 22
  while (e >= 0 && !(t.getUint32(e, true) === 0x06054b50 && e + 22 + t.getUint16(e + 20, true) <= tail.length)) e--
  if (e < 0) throw damaged()
  const count = t.getUint16(e + 10, true)
  const length = t.getUint32(e + 12, true)
  const start = t.getUint32(e + 16, true)
  if (count === 0xffff || length === 0xffffffff || start === 0xffffffff || count > MAX_ENTRIES || length > MAX_DIRECTORY) {
    throw new ImportProblem("The zip file has too many files in it. Make a smaller one with only the .md files.")
  }
  if (start + length > from + e) throw damaged()
  const directory = await bytesOf(file.slice(start, start + length))
  const d = viewOf(directory)
  const entries: Array<ZipEntry> = []
  for (let k = 0, i = 0; k < count; k++) {
    if (i + 46 > length || d.getUint32(i, true) !== 0x02014b50) throw damaged()
    const [flags, method] = [d.getUint16(i + 8, true), d.getUint16(i + 10, true)]
    const [crc, packed, size] = [d.getUint32(i + 16, true), d.getUint32(i + 20, true), d.getUint32(i + 24, true)]
    const nameEnd = i + 46 + d.getUint16(i + 28, true)
    const local = d.getUint32(i + 42, true)
    if (nameEnd > length) throw damaged()
    const name = new TextDecoder().decode(directory.subarray(i + 46, nameEnd))
    i = nameEnd + d.getUint16(i + 30, true) + d.getUint16(i + 32, true)
    if (/[/\\]$/.test(name)) continue
    entries.push({
      name, size,
      read: async () => {
        if (flags & 1) throw new ImportProblem("It is locked with a password.")
        if (method !== 0 && method !== 8) throw new ImportProblem("It is packed in a way this app can't read.")
        const head = await bytesOf(file.slice(local, local + 30))
        if (head.length < 30 || viewOf(head).getUint32(0, true) !== 0x04034b50) throw damaged()
        const at = local + 30 + viewOf(head).getUint16(26, true) + viewOf(head).getUint16(28, true)
        const data = file.slice(at, at + packed)
        if (data.size !== packed || (method === 0 && packed !== size)) throw damaged()
        const bytes = method === 0 ? await bytesOf(data) : await inflate(data, size)
        if (crc32(bytes) !== crc) throw damaged()
        return bytes
      }
    })
  }
  return entries
}
