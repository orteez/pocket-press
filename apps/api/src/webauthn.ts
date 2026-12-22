import { createHash, createPublicKey, generateKeyPairSync, type KeyObject, verify } from "node:crypto"

/**
 * The server's half of WebAuthn (passkeys), on node:crypto alone: https://www.w3.org/TR/webauthn-3/#sctn-rp-operations
 * We ask for no attestation, so nothing here cares which device made a passkey, and the browser hands us
 * the public key as plain SPKI (`getPublicKey()`), so the CBOR copy of it never has to be decoded.
 * Everything in this file is a pure check: challenges, storage and rate limits belong to the callers.
 */

/** Who passkeys are for: the exact origin of the app, and its host name (the "RP ID"). */
export interface RelyingParty { readonly origin: string; readonly rpId: string }

/** `T`, or why it was refused. The reason is for logs and tests: people are told only that it didn't work. */
export type Checked<T> = ({ readonly ok: true } & T) | { readonly ok: false; readonly reason: string }
const no = (reason: string) => ({ ok: false, reason }) as const

export const fromBase64Url = (s: string) => Buffer.from(s, "base64url")
/** The one spelling of these bytes, so an id with stray characters can't pass for a second credential. */
export const canonicalId = (id: string) => fromBase64Url(id).toString("base64url")

/**
 * Browsers only allow passkeys on https (or localhost), and never for an IP address: there is no
 * relying party for anything else, and the app then doesn't offer passkeys.
 */
export const relyingPartyOf = (address: string): RelyingParty | undefined => {
  const url = URL.parse(address)
  if (!url) return undefined
  const local = url.hostname === "localhost" || url.hostname.endsWith(".localhost")
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return undefined
  if (url.hostname.startsWith("[") || /^[\d.]+$/.test(url.hostname)) return undefined
  return { origin: url.origin, rpId: url.hostname }
}

interface ClientData { readonly type: string; readonly challenge: string; readonly origin: string; readonly crossOrigin: boolean }

/** What the browser says it was asked, by whom. Only believable once the signature over it checks out. */
export const readClientData = (clientDataJSON: string): ClientData | undefined => {
  try {
    const c = JSON.parse(fromBase64Url(clientDataJSON).toString("utf8")) as Record<string, unknown> | null
    if (typeof c?.type !== "string" || typeof c.challenge !== "string" || typeof c.origin !== "string") return undefined
    return { type: c.type, challenge: c.challenge, origin: c.origin, crossOrigin: c.crossOrigin === true || c.topOrigin !== undefined }
  } catch {
    return undefined
  }
}

const USER_PRESENT = 0x01
const HAS_CREDENTIAL = 0x40
/** SHA-256 of the RP ID (32 bytes), flags (1), signature counter (4). */
const HEADER_BYTES = 37
/** Then, for a new passkey: the authenticator's model (16), the id's length (2), the id, and the key as CBOR. */
const CREDENTIAL_BYTES = HEADER_BYTES + 18

/** The checks a new passkey and a sign-in share: right kind of request, our page, our site, and a person there. */
const checkContext = (type: string, clientDataJSON: string, challenge: string, auth: Buffer, rp: RelyingParty): string | undefined => {
  const client = readClientData(clientDataJSON)
  if (!client) return "unreadable client data"
  if (client.type !== type) return "wrong type"
  if (client.challenge !== challenge) return "wrong challenge"
  if (client.origin !== rp.origin) return "wrong origin"
  if (client.crossOrigin) return "asked for inside another site's page"
  if (auth.length < HEADER_BYTES) return "short authenticator data"
  if (!auth.subarray(0, 32).equals(createHash("sha256").update(rp.rpId).digest())) return "wrong site"
  if ((auth[32]! & USER_PRESENT) === 0) return "nobody was present"
  return undefined
}

/** ES256 (P-256) or RS256 keys, the two kinds we ask for; anything else, or a key too weak or absurdly large, is refused. */
const importKey = (spki: Buffer): KeyObject | undefined => {
  try {
    const key = createPublicKey({ key: spki, format: "der", type: "spki" })
    const d = key.asymmetricKeyDetails
    if (key.asymmetricKeyType === "ec" && d?.namedCurve === "prime256v1") return key
    const bits = d?.modulusLength ?? 0
    if (key.asymmetricKeyType === "rsa" && bits >= 2048 && bits <= 4096 && d?.publicExponent === 65537n) return key
  } catch {
    // Not a key at all.
  }
  return undefined
}

export interface NewCredential {
  readonly id: string
  readonly clientDataJSON: string
  readonly authenticatorData: string
  readonly publicKey: string
}

/**
 * A new passkey. Without attestation nothing here is signed: it is the word of a browser that holds the
 * writer's session and our fresh challenge, which is all adding a passkey to that same account needs.
 */
export const checkNewCredential = (c: NewCredential, challenge: string, rp: RelyingParty): Checked<{ id: string; publicKey: string; signCount: number }> => {
  const auth = fromBase64Url(c.authenticatorData)
  const problem = checkContext("webauthn.create", c.clientDataJSON, challenge, auth, rp)
  if (problem) return no(problem)
  if ((auth[32]! & HAS_CREDENTIAL) === 0 || auth.length < CREDENTIAL_BYTES) return no("no credential")
  const idEnd = CREDENTIAL_BYTES + auth.readUInt16BE(CREDENTIAL_BYTES - 2)
  const id = canonicalId(c.id)
  if (id === "" || auth.length <= idEnd || auth.subarray(CREDENTIAL_BYTES, idEnd).toString("base64url") !== id) return no("wrong credential id")
  const key = importKey(fromBase64Url(c.publicKey))
  if (!key) return no("unsupported key")
  // The key the browser unpacked must be the one the authenticator made: its raw numbers appear in the CBOR copy.
  const jwk = key.export({ format: "jwk" })
  const cbor = auth.subarray(idEnd)
  for (const part of [jwk.x, jwk.y, jwk.n]) if (part !== undefined && !cbor.includes(fromBase64Url(part))) return no("key doesn't match the credential")
  return { ok: true, id, publicKey: key.export({ format: "der", type: "spki" }).toString("base64url"), signCount: auth.readUInt32BE(33) }
}

export interface Assertion {
  readonly clientDataJSON: string
  readonly authenticatorData: string
  readonly signature: string
}

/** Checked against when no passkey has the given id, so "unknown" costs the same work as "wrong". */
export const DUMMY_PUBLIC_KEY = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({ format: "der", type: "spki" }).toString("base64url")

/** A sign-in: the authenticator signed our challenge, for our site, with the key we have on file. */
export const checkAssertion = (a: Assertion, challenge: string, publicKey: string, rp: RelyingParty): Checked<{ signCount: number }> => {
  const auth = fromBase64Url(a.authenticatorData)
  const problem = checkContext("webauthn.get", a.clientDataJSON, challenge, auth, rp)
  if (problem) return no(problem)
  const key = importKey(fromBase64Url(publicKey))
  if (!key) return no("unsupported key")
  const signed = Buffer.concat([auth, createHash("sha256").update(fromBase64Url(a.clientDataJSON)).digest()])
  // ES256 signatures are DER, RS256 ones PKCS #1 v1.5: both are Node's defaults for these keys.
  if (!verify("sha256", signed, key, fromBase64Url(a.signature))) return no("wrong signature")
  return { ok: true, signCount: auth.readUInt32BE(33) }
}
