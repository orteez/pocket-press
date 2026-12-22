/** Where Editor's read keeps a post's notes on this device (under the account's prefix, so signing out removes them). */
export const notesKey = (account: string, postId: string) => `pp.${account}.read.${postId}`
