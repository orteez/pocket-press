/** localStorage that never throws: it can be full, blocked or missing, and the app must start anyway. */
export const lsGet = (key: string): string | null => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
export const lsSet = (key: string, value: string): boolean => {
  try {
    localStorage.setItem(key, value)
    return true
  } catch {
    return false
  }
}
export const lsRemove = (key: string): void => {
  try {
    localStorage.removeItem(key)
  } catch {
    // nothing to remove it from
  }
}
