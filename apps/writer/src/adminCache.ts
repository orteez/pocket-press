import { lsGet, lsSet } from "./safeStorage.ts"
import { api } from "./api.ts"

const key = (email: string) => `pp.${email}.admin`

/** The last answer the server gave about whether this person administers it, so the account page needs no wait. null: never asked. */
export const cachedAdmin = (email: string): boolean | null => {
  const v = lsGet(key(email))
  return v === null ? null : v === "1"
}

/** Ask the server (when it can be reached) and remember the answer. */
export const refreshAdmin = (email: string): Promise<boolean | null> =>
  api.isAdmin().then(
    (admin) => {
      lsSet(key(email), admin ? "1" : "0")
      return admin
    },
    () => null
  )
