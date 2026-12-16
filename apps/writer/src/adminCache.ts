import { api } from "./api.ts"

const key = (email: string) => `pp.${email}.admin`
const ownerKey = (email: string) => `pp.${email}.owner`

/** The last answer the server gave about whether this person administers it, so the account page needs no wait. null: never asked. */
export const cachedAdmin = (email: string): boolean | null => {
  const v = localStorage.getItem(key(email))
  return v === null ? null : v === "1"
}

/** Whether this person is the owner (god mode), as last answered. */
export const cachedOwner = (email: string): boolean => localStorage.getItem(ownerKey(email)) === "1"

/** Ask the server (when it can be reached) and remember the answers. */
export const refreshAdmin = (email: string): Promise<boolean | null> =>
  api.access().then(
    ({ admin, owner }) => {
      localStorage.setItem(key(email), admin ? "1" : "0")
      localStorage.setItem(ownerKey(email), owner ? "1" : "0")
      return admin
    },
    () => null
  )
