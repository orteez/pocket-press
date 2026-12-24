/**
 * A new post opens ready to type its title. iOS only raises the keyboard for a focus made inside
 * the tap, and the editor arrives later (the post is stored first, and its screen may still be
 * loading). So the tap focuses an unseen field at once, and the title takes the keyboard over
 * from it, with anything typed in between.
 */
let waiting: { field: HTMLTextAreaElement; postId?: string } | null = null

export const dropKeyboard = () => {
  const field = waiting?.field
  waiting = null
  field?.remove()
}

/** Call inside the tap. Returns how to say which post the keyboard is for. */
export const holdKeyboard = (): ((postId: string) => void) => {
  dropKeyboard()
  const field = document.createElement("textarea")
  field.className = "keyboard-hold"
  // The title's own keyboard, so it doesn't change on the hand-over.
  field.setAttribute("enterkeyhint", "next")
  field.setAttribute("autocapitalize", "words")
  field.setAttribute("aria-label", "New post title")
  const mine: NonNullable<typeof waiting> = { field }
  waiting = mine
  // The writer put the keyboard away, or went elsewhere: don't bring it back.
  field.addEventListener("blur", () => { if (waiting === mine) dropKeyboard() })
  window.addEventListener("popstate", dropKeyboard, { once: true })
  document.body.appendChild(field)
  field.focus({ preventScroll: true })
  return (postId) => { mine.postId = postId }
}

export const keyboardHeld = () => waiting !== null

/** The editor for `postId` is up: move the keyboard to its title if the tap was for this post. */
export const takeKeyboard = (postId: string, title: HTMLTextAreaElement | null): string | null => {
  if (!waiting) return null
  if (waiting.postId !== postId || !title) {
    dropKeyboard()
    return null
  }
  const { field } = waiting
  waiting = null
  // Focus first, then remove: the keyboard stays up only if focus moves field to field.
  title.focus({ preventScroll: true })
  field.remove()
  return field.value.replace(/\n/g, " ")
}
