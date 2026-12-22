import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api"
import { Authentication, InvalidCredentials, RateLimited, User } from "./auth.ts"

/**
 * Passkeys (WebAuthn): sign in with a fingerprint, face or screen lock. They only add a way into an
 * account that already exists. The server keeps the public key; the secret never leaves the device
 * (or the password manager that syncs it).
 */
export const Passkey = Schema.Struct({
  passkeyId: Schema.String,
  name: Schema.String,
  createdAt: Schema.String,
  lastUsedAt: Schema.optional(Schema.String)
})
export type Passkey = typeof Passkey.Type

export const MAX_PASSKEYS = 20
/** A challenge must be answered within this long, once. */
export const PASSKEY_CHALLENGE_MINUTES = 5

/** Why a passkey can't be added: too many, already here, this server isn't set up for them, or it didn't check out. */
export class PasskeyRefused extends Schema.TaggedError<PasskeyRefused>()(
  "PasskeyRefused",
  { message: Schema.String },
  { httpApiStatus: 409 }
) {}

/** Bytes as base64url. The limits fit the largest honest value (a 4096-bit RSA key, a 1023-byte id). */
const Bytes = Schema.String.check(Schema.isMaxLength(4096))

/** What the browser needs to ask for a passkey. */
const Challenge = { challenge: Schema.String, rpId: Schema.String }

export class PasskeysApi extends HttpApiGroup.make("passkeys")
  .add(
    HttpApiEndpoint.get("list", "/passkeys", { success: Schema.Array(Passkey) }),
    HttpApiEndpoint.post("addOptions", "/passkeys/options", {
      success: Schema.Struct({
        ...Challenge,
        userId: Schema.String,
        /** Credential ids this account already has, so one device doesn't get two. */
        exclude: Schema.Array(Schema.String)
      }),
      error: [PasskeyRefused, RateLimited]
    }),
    HttpApiEndpoint.post("add", "/passkeys", {
      payload: Schema.Struct({
        name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(60)),
        id: Bytes, clientDataJSON: Bytes, authenticatorData: Bytes, publicKey: Bytes
      }),
      success: Passkey,
      error: PasskeyRefused
    }),
    HttpApiEndpoint.delete("remove", "/passkeys/:passkeyId", {
      params: { passkeyId: Schema.String },
      success: HttpApiSchema.NoContent
    })
  )
  .middleware(Authentication)
  // Public, and asks for no email: the answer is the same for everyone, so it says nothing about who has an account.
  .add(
    HttpApiEndpoint.post("signInOptions", "/auth/passkey/options", {
      success: Schema.Struct(Challenge),
      error: [PasskeyRefused, RateLimited]
    }),
    HttpApiEndpoint.post("signIn", "/auth/passkey", {
      payload: Schema.Struct({ id: Bytes, clientDataJSON: Bytes, authenticatorData: Bytes, signature: Bytes, userHandle: Bytes }),
      success: User,
      error: [InvalidCredentials, RateLimited]
    })
  )
{}
