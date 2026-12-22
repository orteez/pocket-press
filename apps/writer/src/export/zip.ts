/**
 * A zip file with the files stored as they are (no compression), which every unzip tool reads.
 * Names are UTF-8. Small enough to write here instead of shipping a library.
 */
export interface ZipFile {
  /** Path inside the archive, with `/` between folders. */
  readonly name: string
  readonly content: string
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

export const crc32 = (bytes: Uint8Array): number => {
  let c = 0xffffffff
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** A fixed-size zip record from its fields: `[2, x]` is 16 bits, `[4, x]` is 32, little-endian. */
const record = (fields: ReadonlyArray<readonly [2 | 4, number]>): Uint8Array => {
  const out = new Uint8Array(fields.reduce((n, [size]) => n + size, 0))
  const view = new DataView(out.buffer)
  let at = 0
  for (const [size, value] of fields) {
    if (size === 2) view.setUint16(at, value, true)
    else view.setUint32(at, value, true)
    at += size
  }
  return out
}

/** Zip keeps local time, in two seconds steps, from 1980. */
const dosTime = (d: Date) => ({
  time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
  date: (Math.max(0, d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
})

/** Past these a zip needs the ZIP64 format, which isn't written here. */
const MAX_FILES = 0xffff
const MAX_BYTES = 0xffffffff
/** Bit 11: the name is UTF-8. */
const UTF8 = 0x0800

export const zip = (files: ReadonlyArray<ZipFile>, at: Date = new Date()): Uint8Array<ArrayBuffer> => {
  if (files.length > MAX_FILES) throw new Error("too many files for a zip")
  const encoder = new TextEncoder()
  const { time, date } = dosTime(at)
  const body: Array<Uint8Array> = []
  const directory: Array<Uint8Array> = []
  const names = new Set<string>()
  let offset = 0
  for (const file of files) {
    if (names.has(file.name)) throw new Error(`two files called ${file.name}`)
    names.add(file.name)
    const name = encoder.encode(file.name)
    const data = encoder.encode(file.content)
    // Version needed, flags, method (0: stored), time, date, checksum, sizes, name and extra lengths.
    const common = [[2, 20], [2, UTF8], [2, 0], [2, time], [2, date], [4, crc32(data)], [4, data.length], [4, data.length], [2, name.length], [2, 0]] as const
    body.push(record([[4, 0x04034b50], ...common]), name, data)
    directory.push(record([[4, 0x02014b50], [2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]]), name)
    offset += 30 + name.length + data.length
  }
  const size = directory.reduce((n, part) => n + part.length, 0)
  if (offset + size > MAX_BYTES) throw new Error("too big for a zip")
  const end = record([[4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length], [4, size], [4, offset], [2, 0]])
  const parts = [...body, ...directory, end]
  const out = new Uint8Array(offset + size + end.length)
  let to = 0
  for (const part of parts) {
    out.set(part, to)
    to += part.length
  }
  return out
}
