import { PASSKEY_CHALLENGE_MINUTES, type Passkey, type User } from "@pocketpress/schema"
import { Effect } from "effect"
import { AuthProblem, run } from "./api.ts"

/** Loaded on demand: by the Settings screen, and by the sign-in screen when its passkey button is pressed. */

const toBytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))
const toText = (b: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")

const timeout = PASSKEY_CHALLENGE_MINUTES * 60_000
const slowDown = (e: { readonly retryAfterSeconds: number }) =>
  Effect.fail(new AuthProblem(`Too many tries for now. Try again in ${Math.max(1, Math.ceil(e.retryAfterSeconds / 60))} min.`))
const says = (e: { readonly message: string }) => Effect.fail(new AuthProblem(e.message))

/** Run the browser's passkey sheet; its errors become something a person can read. */
const prompt = async (ask: () => Promise<Credential | null>): Promise<PublicKeyCredential> => {
  try {
    const credential = await ask()
    if (credential) return credential as PublicKeyCredential
  } catch (err) {
    const name = (err as { name?: string }).name
    if (name === "InvalidStateError") throw new AuthProblem("This device already has a passkey for your account.")
    if (name === "SecurityError") throw new AuthProblem("Passkeys don't work at this address.")
  }
  // Closed, timed out, or no passkey here: browsers don't say which, on purpose.
  throw new AuthProblem("No passkey was used. Try again when you're ready.")
}

export const listPasskeys = (): Promise<ReadonlyArray<Passkey>> => run((c) => c.passkeys.list())
export const removePasskey = (passkeyId: string): Promise<void> => run((c) => c.passkeys.remove({ params: { passkeyId } }))

export const addPasskey = async (email: string, name: string): Promise<Passkey> => {
  const options = await run((c) => c.passkeys.addOptions().pipe(Effect.catchTags({ PasskeyRefused: says, RateLimited: slowDown })))
  const credential = await prompt(() =>
    navigator.credentials.create({
      publicKey: {
        challenge: toBytes(options.challenge),
        rp: { id: options.rpId, name: "PocketPress" },
        user: { id: new TextEncoder().encode(options.userId), name: email, displayName: email },
        pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
        // Kept on the device with the account's name, so signing in needs no email typed.
        authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "preferred" },
        excludeCredentials: options.exclude.map((id) => ({ type: "public-key", id: toBytes(id) })),
        attestation: "none",
        timeout
      }
    })
  )
  const response = credential.response as AuthenticatorAttestationResponse
  const publicKey = response.getPublicKey?.()
  if (!publicKey) throw new AuthProblem("This browser is too old to add a passkey.")
  const payload = {
    name, id: credential.id, clientDataJSON: toText(response.clientDataJSON),
    authenticatorData: toText(response.getAuthenticatorData()), publicKey: toText(publicKey)
  }
  return run((c) => c.passkeys.add({ payload }).pipe(Effect.catchTag("PasskeyRefused", says)))
}

/** The browser shows the accounts it has passkeys for; the server learns who it is only from the one picked. */
export const signInWithPasskey = async (): Promise<User> => {
  const options = await run((c) => c.passkeys.signInOptions().pipe(Effect.catchTags({ PasskeyRefused: says, RateLimited: slowDown })))
  const credential = await prompt(() =>
    navigator.credentials.get({ publicKey: { challenge: toBytes(options.challenge), rpId: options.rpId, userVerification: "preferred", timeout } })
  )
  const response = credential.response as AuthenticatorAssertionResponse
  const payload = {
    id: credential.id, clientDataJSON: toText(response.clientDataJSON), authenticatorData: toText(response.authenticatorData),
    signature: toText(response.signature), userHandle: response.userHandle ? toText(response.userHandle) : ""
  }
  return run((c) => c.passkeys.signIn({ payload }).pipe(Effect.catchTags({ InvalidCredentials: says, RateLimited: slowDown })))
}
