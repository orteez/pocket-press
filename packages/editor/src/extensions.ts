import type { AnyExtension } from "@tiptap/core"
import Bold from "@tiptap/extension-bold"
import Code from "@tiptap/extension-code"
import Document from "@tiptap/extension-document"
import HorizontalRule from "@tiptap/extension-horizontal-rule"
import HardBreak from "@tiptap/extension-hard-break"
import Italic from "@tiptap/extension-italic"
import Link from "@tiptap/extension-link"
import Text from "@tiptap/extension-text"
import { Placeholder } from "@tiptap/extensions/placeholder"
import { UndoRedo } from "@tiptap/extensions/undo-redo"
import { TypingShortcuts } from "./shortcuts.ts"
import { KeptBlock } from "./kept-block.ts"
import type { ImageViewOptions } from "./image-view.ts"
import { AltMark, type AltMarkOptions } from "./alt-mark.ts"
import { VariantBlock, type VariantBlockOptions } from "./variant-block.ts"

export interface PocketPressExtensionOptions extends Partial<VariantBlockOptions>, Partial<AltMarkOptions> {
  placeholder?: string
  /** How to show uploaded pictures and open their settings. Without it they are placeholders. */
  image?: ImageViewOptions
}

/** The full editor schema: a post is a list of variant blocks, dividers and kept (uneditable) blocks. */
export const pocketPressExtensions = (o: PocketPressExtensionOptions = {}): Array<AnyExtension> => [
  Document.extend({ content: "(variantBlock | horizontalRule | keptBlock)+" }),
  Text,
  VariantBlock.configure({
    ...(o.onOpenVariants ? { onOpenVariants: o.onOpenVariants } : {}),
    ...(o.onVariantLimit ? { onVariantLimit: o.onVariantLimit } : {}),
    ...(o.onVariantChange ? { onVariantChange: o.onVariantChange } : {}),
    ...(o.onExitTop ? { onExitTop: o.onExitTop } : {})
  }),
  HorizontalRule.extend({
    addAttributes() {
      return { blockId: { default: null, rendered: false }, blockAttrs: { default: null, rendered: false } }
    }
  }),
  KeptBlock.configure({ image: o.image }),
  HardBreak,
  Bold,
  Italic,
  Code,
  Link.configure({ openOnClick: false, autolink: true }),
  AltMark.configure(o.onOpen ? { onOpen: o.onOpen } : {}),
  TypingShortcuts,
  UndoRedo,
  Placeholder.configure({ placeholder: o.placeholder ?? "Write something…" })
]
