import { Effect, Layer, Option } from "effect"
import { normalizeEmail } from "./Accounts.ts"
import { Db } from "./Db.ts"
import { MailStore, type MailBlock } from "./MailStore.ts"

export const mailStorePg = Layer.effect(
  MailStore,
  Effect.gen(function* () {
    const db = yield* Db
    return MailStore.of({
      blockOf: (email) =>
        Effect.map(db.query("select reason, at from mail_blocks where email = $1", [normalizeEmail(email)]), ([r]) =>
          r ? Option.some<MailBlock>({ reason: r.reason, at: r.at }) : Option.none()),
      block: (email, reason) =>
        Effect.asVoid(db.query(
          `insert into mail_blocks (email, reason, at) values ($1, $2, $3)
           on conflict (email) do update set reason = excluded.reason, at = excluded.at
           where mail_blocks.reason = 'bounce' and excluded.reason = 'complaint'`,
          [normalizeEmail(email), reason, new Date().toISOString()]
        )),
      clearBounce: (email) => Effect.asVoid(db.query("delete from mail_blocks where email = $1 and reason = 'bounce'", [normalizeEmail(email)])),
      forget: (email) => Effect.asVoid(db.query("delete from mail_blocks where email = $1", [normalizeEmail(email)]))
    })
  })
)
