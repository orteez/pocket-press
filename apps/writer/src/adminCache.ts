import type { AdminAccess } from "@pocketpress/schema"
import { lsGet, lsSet } from "./safeStorage.ts"
import { api } from "./api.ts"

const key = (email: string) => `pp.${email}.admin`
const ownerKey = (email: string) => `pp.${email}.owner`

/** The last answer the server gave about whether this person administers it, so the account page needs no wait. null: never asked. */
export const cachedAdmin = (email: string): boolean | null => {
  const v = lsGet(key(email))
  return v === null ? null : v === "1"
}

/** Whether this person is the owner (god mode), as last answered. */
export const cachedOwner = (email: string): boolean => lsGet(ownerKey(email)) === "1"

/** Ask the server (when it can be reached) and remember the answers. */
export const refreshAdmin = (email: string): Promise<AdminAccess | null> =>
  api.access().then(
    (access) => {
      lsSet(key(email), access.admin ? "1" : "0")
      lsSet(ownerKey(email), access.owner ? "1" : "0")
      return access
    },
    () => null
  )

/** For admins: the last hour's emails, when any of them couldn't be sent. */
export const emailTrouble = (access: AdminAccess | null): string | null => {
  const { sent = 0, failed = 0 } = access?.email ?? {}
  return failed === 0 ? null : `${failed} of ${sent + failed} emails couldn't be sent in the last hour, so sign-in links may not arrive. The server log says why.`
}
