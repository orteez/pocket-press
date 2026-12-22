import type { Blog, Publication, ThemeId } from "@pocketpress/schema"
import type { LocalStore } from "../local/store.ts"

/**
 * How the blog looked when this device last heard from the server, so an export made offline has
 * the writer's theme and the published posts' addresses.
 */
export interface BlogLook {
  readonly blog: Blog | null
  readonly posts: Readonly<Record<string, { readonly slug: string; readonly themeId: ThemeId | null; readonly publishedAt: string }>>
}

const KEY = "blogLook"

export const rememberLook = (store: LocalStore, blog: Blog | null, published: ReadonlyArray<Publication>): Promise<void> =>
  store.setMeta(KEY, {
    blog,
    posts: Object.fromEntries(published.map((p) => [p.postId, { slug: p.slug, themeId: p.themeId, publishedAt: p.publishedAt }]))
  } satisfies BlogLook)

export const recallLook = (store: LocalStore): Promise<BlogLook | undefined> => store.getMeta<BlogLook>(KEY)
