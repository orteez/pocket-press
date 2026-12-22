import { done, openDb, request } from "../local/idb.ts"

/**
 * Pictures added on this device, in their own database (so adding it never has to upgrade the
 * drafts'). A record is written before its block goes into the post, and stays after the upload
 * with only the small copy, so the picture still shows offline.
 */
export interface ImageRecord {
  readonly imageId: string
  readonly type: "image/webp" | "image/jpeg"
  readonly width: number
  readonly height: number
  /** Bytes are kept as buffers: Safari has lost Blobs stored in IndexedDB. Dropped once uploaded. */
  readonly large?: ArrayBuffer
  readonly small: ArrayBuffer
  readonly uploaded: boolean
  /** The server won't take it, in words for the writer, and when it said so. */
  readonly problem?: string
  readonly problemAt?: number
}

export const imagesDbName = (account: string) => `pocketpress-images:${account}`
const IMAGES = "images"

export class ImageRecords {
  private constructor(private readonly db: IDBDatabase) {}

  static async open(account: string): Promise<ImageRecords> {
    return new ImageRecords(await openDb(imagesDbName(account), 1, (db) => void db.createObjectStore(IMAGES, { keyPath: "imageId" })))
  }

  close() {
    this.db.close()
  }
  async get(imageId: string): Promise<ImageRecord | undefined> {
    return (await request(this.db.transaction(IMAGES).objectStore(IMAGES).get(imageId))) as ImageRecord | undefined
  }
  async all(): Promise<Array<ImageRecord>> {
    return (await request(this.db.transaction(IMAGES).objectStore(IMAGES).getAll())) as Array<ImageRecord>
  }
  async put(record: ImageRecord): Promise<void> {
    const tx = this.db.transaction(IMAGES, "readwrite")
    tx.objectStore(IMAGES).put(record)
    await done(tx)
  }
}
