import { Effect, Layer } from "effect"
import { Accounts } from "./Accounts.ts"
import { accountsPg } from "./AccountsPg.ts"
import { AiStore } from "./AiStore.ts"
import { aiStorePg } from "./AiStorePg.ts"
import { databaseUrl, layerFromUrl } from "./Db.ts"
import { FragmentStore } from "./FragmentStore.ts"
import { fragmentStorePg } from "./FragmentStorePg.ts"
import { ImageFiles } from "./ImageFiles.ts"
import { ImageStore } from "./ImageStore.ts"
import { imageStorePg } from "./ImageStorePg.ts"
import { MailStore } from "./MailStore.ts"
import { mailStorePg } from "./MailStorePg.ts"
import { Moderation, moderationPg } from "./Moderation.ts"
import { PostStore } from "./PostStore.ts"
import { postStorePg } from "./PostStorePg.ts"
import { Publishing } from "./Publishing.ts"
import { SignUps } from "./signups.ts"
import { publishingPg } from "./PublishingPg.ts"

/** Postgres when DATABASE_URL is set (migrated on startup); otherwise in memory, with a loud warning. */
const Stores = Layer.unwrap(
  Effect.gen(function* () {
    const url = yield* databaseUrl
    if (url !== undefined) {
      yield* Effect.logInfo("DATABASE_URL set: using Postgres")
      return Layer.mergeAll(postStorePg, fragmentStorePg, publishingPg, accountsPg, moderationPg, aiStorePg, mailStorePg, imageStorePg).pipe(Layer.provideMerge(layerFromUrl(url)))
    }
    yield* Effect.logWarning("No DATABASE_URL: using the in-memory store. For testing only: every draft, account and blog is lost when this process restarts.")
    return Layer.mergeAll(PostStore.layerMemory, FragmentStore.layerMemory, Publishing.layerMemory, Accounts.layerMemory, Moderation.layerMemory, AiStore.layerMemory, MailStore.layerMemory, ImageStore.layerMemory)
  })
)

/** The stores, plus the sign-up policy that reads accounts from them. */
export const StoresFromEnv = Layer.merge(SignUps.layer.pipe(Layer.provideMerge(Stores)), ImageFiles.layerFromEnv)
