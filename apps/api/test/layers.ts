import { Effect, Layer } from "effect"
import { Accounts } from "../src/Accounts.ts"
import { accountsPg } from "../src/AccountsPg.ts"
import { Db, layerFromUrl } from "../src/Db.ts"
import { FragmentStore } from "../src/FragmentStore.ts"
import { fragmentStorePg } from "../src/FragmentStorePg.ts"
import { PostStore } from "../src/PostStore.ts"
import { postStorePg } from "../src/PostStorePg.ts"
import { Publishing } from "../src/Publishing.ts"
import { publishingPg } from "../src/PublishingPg.ts"

/**
 * The stores the tests run against. In memory by default; with TEST_DATABASE_URL set, the same
 * tests run against Postgres (emptied each time a store is built), so the two can't drift apart.
 */
const url = process.env.TEST_DATABASE_URL

const cleanDb = url
  ? Layer.effect(
      Db,
      Effect.gen(function* () {
        const db = yield* Db
        yield* db.query("truncate users, sessions, sign_in_links, access_tokens, posts, fragments, blogs, series, publications cascade")
        return db
      })
    ).pipe(Layer.provide(layerFromUrl(url, { max: 4 })))
  : undefined

export const usingPostgres = cleanDb !== undefined

export const postStoreLayer = cleanDb ? postStorePg.pipe(Layer.provide(cleanDb)) : PostStore.layerMemory
export const accountsLayer = cleanDb ? accountsPg.pipe(Layer.provide(cleanDb)) : Accounts.layerMemory
/** All four stores sharing one (emptied) database. */
export const stores = cleanDb
  ? Layer.mergeAll(postStorePg, fragmentStorePg, publishingPg, accountsPg).pipe(Layer.provide(cleanDb))
  : Layer.mergeAll(PostStore.layerMemory, FragmentStore.layerMemory, Publishing.layerMemory, Accounts.layerMemory)
