import type { Editor } from "@tiptap/core"

/**
 * What "Alt" does with a selection: a phrase that already has alternatives opens them, any other
 * opens the field for its first one. Returns which to show, or null if there is nothing to do.
 * Doesn't focus the editor: the popover's field takes the focus, inside the same tap.
 */
export const openAlt = (editor: Editor): { altId: string | null } | null => {
  const { from, to } = editor.state.selection
  let existing: string | null = null
  editor.state.doc.nodesBetween(from, to, (node) => {
    existing ??= (node.marks.find((m) => m.type.name === "alt")?.attrs.altId as string | undefined) ?? null
  })
  if (existing) return { altId: existing }
  return editor.commands.startAlt() ? { altId: null } : null
}
