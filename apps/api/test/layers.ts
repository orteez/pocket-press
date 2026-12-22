import { Effect, Layer } from "effect"
import { Accounts } from "../src/Accounts.ts"
import { accountsPg } from "../src/AccountsPg.ts"
import { AiStore } from "../src/AiStore.ts"
import { aiStorePg } from "../src/AiStorePg.ts"
import { Db, layerFromUrl } from "../src/Db.ts"
import { FragmentStore } from "../src/FragmentStore.ts"
import { fragmentStorePg } from "../src/FragmentStorePg.ts"
import { ImageFiles } from "../src/ImageFiles.ts"
import { ImageStore } from "../src/ImageStore.ts"
import { imageStorePg } from "../src/ImageStorePg.ts"
import { MailStore } from "../src/MailStore.ts"
import { mailStorePg } from "../src/MailStorePg.ts"
import { Moderation, moderationPg } from "../src/Moderation.ts"
import { PostStore } from "../src/PostStore.ts"
import { postStorePg } from "../src/PostStorePg.ts"
import { Publishing } from "../src/Publishing.ts"
import { SignUps } from "../src/signups.ts"
import { publishingPg } from "../src/PublishingPg.ts"
import { Subscribers } from "../src/Subscribers.ts"
import { subscribersPg } from "../src/SubscribersPg.ts"
import { ViewCounter, ViewStore } from "../src/Views.ts"
import { viewStorePg } from "../src/ViewStorePg.ts"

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
        yield* db.query("truncate invites, users, sessions, sign_in_links, access_tokens, passkeys, passkey_challenges, oauth_codes, oauth_connections, posts, fragments, blogs, series, publications, first_publishes, reports, takedowns, audit, ai_consents, ai_calls, mail_blocks, subscribers, post_views, images cascade")
        return db
      })
    ).pipe(Layer.provide(layerFromUrl(url, { max: 4 })))
  : undefined

export const usingPostgres = cleanDb !== undefined

/** A view counter over its own store, for tests that put their stores together themselves. */
export const viewsLayer = ViewCounter.layer.pipe(Layer.provide(cleanDb ? viewStorePg.pipe(Layer.provide(cleanDb)) : ViewStore.layerMemory))

export const postStoreLayer = cleanDb ? postStorePg.pipe(Layer.provide(cleanDb)) : PostStore.layerMemory
export const accountsLayer = cleanDb ? accountsPg.pipe(Layer.provide(cleanDb)) : Accounts.layerMemory
/** All the stores sharing one (emptied) database. */
const base = cleanDb
  ? Layer.mergeAll(postStorePg, fragmentStorePg, publishingPg, accountsPg, moderationPg, aiStorePg, mailStorePg, subscribersPg, viewStorePg, imageStorePg).pipe(Layer.provide(cleanDb))
  : Layer.mergeAll(PostStore.layerMemory, FragmentStore.layerMemory, Publishing.layerMemory, Accounts.layerMemory, Moderation.layerMemory, AiStore.layerMemory, MailStore.layerMemory, Subscribers.layerMemory, ViewStore.layerMemory, ImageStore.layerMemory)
/** Plus the sign-up policy (open unless a test sets SIGNUPS in its config) and the view counter. */
export const stores = Layer.merge(Layer.mergeAll(SignUps.layer, ViewCounter.layer).pipe(Layer.provideMerge(base)), ImageFiles.layerMemory)
export const imageStoreLayer = cleanDb ? imageStorePg.pipe(Layer.provide(cleanDb)) : ImageStore.layerMemory
/** Accounts with the sign-up policy on top, for tests that build their own stores. */
export const accountsWithPolicy = SignUps.layer.pipe(Layer.provideMerge(accountsLayer))
