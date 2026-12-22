import {
  activeVariant, AiMode, CurrentUser, MAX_VARIANTS, plainText,
  type Block, type BlockType, type PostDraft, type TextRun, type Variant
} from "@pocketpress/schema"
import { Context, Effect, Layer, Option, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { randomBytes } from "node:crypto"
import { Accounts } from "./Accounts.ts"
import { ALL_SCOPES, type AssistantScope, OAUTH_TOKEN_PREFIX } from "./Connections.ts"
import { FragmentStore } from "./FragmentStore.ts"
import { makeAssistantOrigin, resourceMetadataUrl, resourceOf, SCOPE_TEXT } from "./mcpOAuth.ts"
import { PostStore } from "./PostStore.ts"
import { mcpLimiter } from "./rateLimit.ts"

/**
 * MCP server for assistants (Claude and others). Owner's call: assistants may read posts,
 * create drafts and add versions or alternative phrasings, never change what the writer
 * wrote. Everything they add is marked as AI and is one swipe away, not the default.
 */

export class ToolError extends Schema.TaggedError<ToolError>()("ToolError", { message: Schema.String }) {}

/** What this request's token may do. A personal token may do everything here; a connected app what the writer allowed. Nothing, unless someone says otherwise. */
const Allowed = Context.Reference<ReadonlyArray<AssistantScope>>("pocketpress/McpAllowed", { defaultValue: () => [] })
const READ_ONLY = "The writer lets this app read but not suggest. To change that, disconnect it in PocketPress (Assistants) and connect it again."
const maySuggest = Effect.gen(function* () {
  if (!(yield* Allowed).includes("suggest")) return yield* new ToolError({ message: READ_ONLY })
})
/** The tools that add something. Each one also checks for itself. */
const SUGGESTING = new Set(["create_draft", "add_version", "add_alternatives"])
/** Does this JSON-RPC body (one message or a batch) call one of them? */
const wantsToSuggest = (body: string): boolean => {
  try {
    const parsed: unknown = JSON.parse(body)
    return (Array.isArray(parsed) ? parsed : [parsed]).some((m) => m?.method === "tools/call" && SUGGESTING.has(m.params?.name))
  } catch { return false }
}

const id = (prefix: string) => `${prefix}${randomBytes(9).toString("base64url")}`
const now = () => new Date().toISOString()

const VersionOut = Schema.Struct({
  versionId: Schema.String,
  source: Schema.String,
  mode: Schema.optional(Schema.String),
  text: Schema.String,
  active: Schema.Boolean
})
const BlockOut = Schema.Struct({
  blockId: Schema.String,
  type: Schema.String,
  /** Headings: 2 or 3. */
  level: Schema.optional(Schema.Number),
  /** Lists: numbered rather than bulleted. Items are the lines of the text. */
  ordered: Schema.optional(Schema.Boolean),
  /** The version the writer has chosen. */
  text: Schema.String,
  versions: Schema.Array(VersionOut),
  /** Inline phrases with alternatives, in the chosen version. */
  alternatives: Schema.Array(Schema.Struct({ phrase: Schema.String, options: Schema.Array(Schema.String) })),
  needsChoice: Schema.Boolean
})
const PostOut = Schema.Struct({
  postId: Schema.String,
  title: Schema.String,
  slug: Schema.String,
  tags: Schema.Array(Schema.String),
  archived: Schema.Boolean,
  updatedAt: Schema.String,
  blocks: Schema.Array(BlockOut)
})
const SummaryOut = Schema.Struct({
  postId: Schema.String, title: Schema.String, excerpt: Schema.String, tags: Schema.Array(Schema.String), archived: Schema.Boolean, updatedAt: Schema.String
})

const FragmentOut = Schema.Struct({
  fragmentId: Schema.String, text: Schema.String, createdAt: Schema.String, usedIn: Schema.NullOr(Schema.String)
})

/** A library can hold thousands of posts and notes: listings come a page at a time. */
const PAGE = 50
const MAX_PAGE = 200
const pageParams = {
  query: Schema.optional(Schema.String.check(Schema.isMaxLength(200))).annotate({ description: "Only items containing this text, ignoring case." }),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_PAGE }))).annotate({ description: `How many to return: ${PAGE} unless set, ${MAX_PAGE} at most.` }),
  offset: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))).annotate({ description: "How many to skip: pass the previous answer's nextOffset." })
}
const pageOut = {
  /** How many match, on every page. */
  total: Schema.Number,
  /** Where the next page starts; absent on the last one. */
  nextOffset: Schema.optional(Schema.Number)
}
const page = <A>(all: ReadonlyArray<A>, { limit = PAGE, offset = 0 }: { readonly limit?: number | undefined; readonly offset?: number | undefined }) => ({
  items: all.slice(offset, offset + limit),
  total: all.length,
  ...(offset + limit < all.length ? { nextOffset: offset + limit } : {})
})
const matches = (query: string | undefined, ...texts: ReadonlyArray<string>) => {
  const q = query?.trim().toLowerCase()
  return !q || texts.some((t) => t.toLowerCase().includes(q))
}

const NewBlock = Schema.Struct({
  type: Schema.Literals(["paragraph", "heading", "quote", "list"]),
  text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(10_000)).annotate({ description: "Plain text, not Markdown. For a list, one item per line without bullets or numbers." }),
  level: Schema.optional(Schema.Literals([2, 3])).annotate({ description: "Headings only: 2 (the default) or 3." }),
  ordered: Schema.optional(Schema.Boolean).annotate({ description: "Lists only: true for a numbered list." })
})

const ListPosts = Tool.make("list_posts", {
  description:
    "List the writer's posts, most recently edited first, a page at a time. query looks in the title, the opening words and the tags, not the whole text.",
  parameters: Schema.Struct(pageParams),
  success: Schema.Struct({ posts: Schema.Array(SummaryOut), ...pageOut }),
  failure: ToolError,
  dependencies: [CurrentUser]
}).annotate(Tool.Readonly, true).annotate(Tool.OpenWorld, false)

const ListFragments = Tool.make("list_fragments", {
  description:
    "List the notes in the writer's inbox: quick fragments captured on the go, oldest first and a page at a time, to be shaped into posts. Pass includeUsed to also get fragments already used in a post (usedIn is that post's id). To shape fragments into a draft, call create_draft; the fragments stay in the writer's inbox for them to clear.",
  parameters: Schema.Struct({ includeUsed: Schema.optional(Schema.Boolean), ...pageParams }),
  success: Schema.Struct({ fragments: Schema.Array(FragmentOut), ...pageOut }),
  failure: ToolError,
  dependencies: [CurrentUser]
}).annotate(Tool.Readonly, true).annotate(Tool.OpenWorld, false)

const ReadPost = Tool.make("read_post", {
  description:
    "Read one post: its title and blocks. Each block lists every version (the writer's and AI ones) and marks which one the writer chose. Use the blockId values with add_version and add_alternatives.",
  parameters: Schema.Struct({ postId: Schema.String }),
  success: PostOut,
  failure: ToolError,
  dependencies: [CurrentUser]
}).annotate(Tool.Readonly, true).annotate(Tool.OpenWorld, false)

const CreateDraft = Tool.make("create_draft", {
  description:
    "Create a new draft post for the writer. Every block is marked as written by AI. The writer edits and decides what to keep; nothing is published.",
  parameters: Schema.Struct({
    title: Schema.String.check(Schema.isMaxLength(200)),
    blocks: Schema.Array(NewBlock).check(Schema.isMinLength(1), Schema.isMaxLength(200))
  }),
  success: Schema.Struct({ postId: Schema.String, slug: Schema.String }),
  failure: ToolError,
  dependencies: [CurrentUser]
}).annotate(Tool.Destructive, false).annotate(Tool.OpenWorld, false)

const AddVersion = Tool.make("add_version", {
  description:
    `Suggest another version of one block. It is added next to the writer's text, which stays the chosen version; the writer swipes to compare. A block holds at most ${MAX_VARIANTS} versions.`,
  parameters: Schema.Struct({
    postId: Schema.String,
    blockId: Schema.String,
    text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(10_000)),
    mode: Schema.optional(AiMode).annotate({ description: "What kind of edit this is, e.g. tighten, punchier, simplify." })
  }),
  success: Schema.Struct({ blockId: Schema.String, versionId: Schema.String, versions: Schema.Number }),
  failure: ToolError,
  dependencies: [CurrentUser]
}).annotate(Tool.Destructive, false).annotate(Tool.OpenWorld, false)

const AddAlternatives = Tool.make("add_alternatives", {
  description:
    "Offer alternative wordings for a phrase inside a block's chosen version. The phrase itself stays as written; the writer taps it to pick an option.",
  parameters: Schema.Struct({
    postId: Schema.String,
    blockId: Schema.String,
    phrase: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
    options: Schema.Array(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200))).check(Schema.isMinLength(1), Schema.isMaxLength(4))
  }),
  success: Schema.Struct({ blockId: Schema.String, options: Schema.Array(Schema.String) }),
  failure: ToolError,
  dependencies: [CurrentUser]
}).annotate(Tool.Destructive, false).annotate(Tool.OpenWorld, false)

export const PocketPressTools = Toolkit.make(ListPosts, ListFragments, ReadPost, CreateDraft, AddVersion, AddAlternatives)

const blockOut = (b: Block) => {
  const active = activeVariant(b)
  return {
    blockId: b.id,
    type: b.type,
    ...(b.type === "heading" ? { level: b.attrs?.level === 3 ? 3 : 2 } : {}),
    ...(b.type === "list" ? { ordered: b.attrs?.ordered === true } : {}),
    text: plainText(active.content),
    versions: b.variants.map((v) => ({
      versionId: v.id, source: v.source, ...(v.mode ? { mode: v.mode } : {}), text: plainText(v.content), active: v.id === b.activeId
    })),
    alternatives: active.content.flatMap((r) =>
      (r.marks ?? []).flatMap((m) => (m.type === "alt" ? [{ phrase: r.text, options: m.options }] : []))
    ),
    needsChoice: b.conflict === true
  }
}

/**
 * Split the run holding the first unmarked-by-alt occurrence of `phrase` and put an alt mark on
 * it. The text doesn't change. None when the phrase isn't inside a single run.
 */
export const markAlternatives = (content: ReadonlyArray<TextRun>, phrase: string, options: ReadonlyArray<string>): Option.Option<Array<TextRun>> => {
  for (let i = 0; i < content.length; i++) {
    const run = content[i]!
    if (run.marks?.some((m) => m.type === "alt")) continue
    const at = run.text.indexOf(phrase)
    if (at < 0) continue
    const all = [phrase, ...options.filter((o) => o !== phrase)]
    const piece = (text: string, marks: TextRun["marks"]): Array<TextRun> => (text ? [marks && marks.length ? { text, marks } : { text }] : [])
    const alt = { type: "alt" as const, altId: id("alt_"), options: [...new Set(all)], activeIndex: 0 }
    return Option.some([
      ...content.slice(0, i),
      ...piece(run.text.slice(0, at), run.marks),
      { text: phrase, marks: [...(run.marks ?? []), alt] },
      ...piece(run.text.slice(at + phrase.length), run.marks),
      ...content.slice(i + 1)
    ])
  }
  return Option.none()
}

const ToolHandlers = PocketPressTools.toLayer(
  Effect.gen(function* () {
    const store = yield* PostStore
    const fragments = yield* FragmentStore
    const owner = Effect.gen(function* () { return (yield* CurrentUser).userId })

    const loadPost = Effect.fnUntraced(function* (postId: string) {
      const post = yield* store.get(yield* owner, postId)
      if (Option.isNone(post)) return yield* new ToolError({ message: `No post ${postId}. Use list_posts to find post ids.` })
      return post.value
    })
    const loadBlock = Effect.fnUntraced(function* (post: PostDraft, blockId: string) {
      const block = post.blocks.find((b) => b.id === blockId)
      if (!block) return yield* new ToolError({ message: `No block ${blockId} in this post. Use read_post to see block ids.` })
      if (block.type === "divider") return yield* new ToolError({ message: "Dividers have no text." })
      return block
    })
    /**
     * Change one block, compare-and-set: read it, let `change` build the new block from what's
     * there now, and write it only if nobody changed the block meanwhile; otherwise read again.
     * A device editing at the same moment never loses its text, and the assistant's addition
     * never lands on (or gets dropped by) text it didn't see. `change` may return the block
     * unchanged to mean "nothing to write".
     */
    const edit = Effect.fnUntraced(function* <A>(
      postId: string,
      blockId: string,
      change: (block: Block) => Effect.Effect<{ readonly block: Block; readonly result: A }, ToolError>
    ) {
      yield* maySuggest
      for (let attempt = 0; attempt < 3; attempt++) {
        const block = yield* loadBlock(yield* loadPost(postId), blockId)
        const next = yield* change(block)
        if (next.block === block) return next.result
        const written = yield* store.updateBlocks(yield* owner, postId, [
          { opId: id("op_mcp_"), blockId, baseRev: block.rev, block: next.block }
        ]).pipe(
          Effect.map(() => true),
          Effect.catchTag("BlockMoved", () => Effect.succeed(false)),
          Effect.catchTag("PostNotFound", () => Effect.fail(new ToolError({ message: `No post ${postId}.` }))),
          Effect.catchTag("QuotaExceeded", (q) => Effect.fail(new ToolError({ message: q.message })))
        )
        if (written) return next.result
      }
      return yield* new ToolError({ message: "The writer is editing this block right now. Read the post again and retry in a moment." })
    })

    return PocketPressTools.of({
      list_posts: ({ query, ...at }) =>
        Effect.flatMap(owner, store.list).pipe(
          Effect.map((all) => {
            const { items, ...rest } = page(all.filter((p) => matches(query, p.title, p.excerpt, ...p.tags)), at)
            return {
              posts: items.map(({ postId, title, excerpt, tags, archived, updatedAt }) => ({ postId, title, excerpt, tags, archived: archived === true, updatedAt })),
              ...rest
            }
          })
        ),

      list_fragments: ({ includeUsed, query, ...at }) =>
        Effect.flatMap(owner, fragments.list).pipe(
          Effect.map((all) => {
            const { items, ...rest } = page(all.filter((f) => (includeUsed || f.usedIn === null) && matches(query, f.text)).reverse(), at)
            return { fragments: items.map(({ fragmentId, text, createdAt, usedIn }) => ({ fragmentId, text, createdAt, usedIn })), ...rest }
          })
        ),

      read_post: ({ postId }) =>
        Effect.map(loadPost(postId), (p) => ({
          postId: p.postId, title: p.title, slug: p.slug, tags: p.tags, archived: p.archived === true, updatedAt: p.updatedAt, blocks: p.blocks.map(blockOut)
        })),

      create_draft: Effect.fnUntraced(function* ({ title, blocks }) {
        yield* maySuggest
        const postId = id("p_")
        const created = now()
        const draft: Array<Block> = blocks.map((b) => {
          const vid = id("v_")
          const variant: Variant = { id: vid, content: [{ text: b.text }], source: "ai", createdAt: created }
          const type: BlockType = b.type
          const attrs = type === "heading" ? { level: b.level ?? 2 } : type === "list" && b.ordered ? { ordered: true } : undefined
          return { id: id("b_"), type, ...(attrs ? { attrs } : {}), variants: [variant], activeId: vid, rev: 0 }
        })
        const { post } = yield* store.sync(yield* owner, postId, {
          title,
          order: draft.map((b) => b.id),
          ops: draft.map((b) => ({ opId: id("op_mcp_"), blockId: b.id, baseRev: 0, block: b }))
        }).pipe(Effect.mapError((e) => new ToolError({ message: e._tag === "QuotaExceeded" ? e.message : "Could not create the draft. Try again." })))
        return { postId, slug: post.slug }
      }),

      add_version: ({ postId, blockId, text, mode }) =>
        edit(postId, blockId, Effect.fnUntraced(function* (block) {
          const existing = block.variants.find((v) => plainText(v.content) === text)
          if (existing) return { block, result: { blockId, versionId: existing.id, versions: block.variants.length } }
          if (block.variants.length >= MAX_VARIANTS) {
            return yield* new ToolError({
              message: `This block already has ${MAX_VARIANTS} versions. The writer needs to remove one before another can be added.`
            })
          }
          const variant: Variant = { id: id("v_ai_"), content: [{ text }], source: "ai", ...(mode ? { mode } : {}), createdAt: now() }
          const variants = [...block.variants, variant]
          return { block: { ...block, variants }, result: { blockId, versionId: variant.id, versions: variants.length } }
        })),

      add_alternatives: ({ postId, blockId, phrase, options }) =>
        edit(postId, blockId, Effect.fnUntraced(function* (block) {
          const active = activeVariant(block)
          const content = markAlternatives(active.content, phrase, options)
          if (Option.isNone(content)) {
            return yield* new ToolError({
              message: `"${phrase}" isn't in this block's chosen version as plain text (or it already has alternatives). Use read_post to see the text.`
            })
          }
          const variants = block.variants.map((v) => (v.id === active.id ? { ...v, content: content.value } : v))
          return { block: { ...block, variants }, result: { blockId, options: [...new Set([phrase, ...options])] } }
        }))
    })
  })
)

/**
 * Bearer access token -> CurrentUser for the MCP endpoint: a personal token (`ppat_`), or one an app
 * got through OAuth, which must be for this very address. Missing or unknown tokens get a 401 before
 * any MCP processing, and it says where an app can ask to be let in.
 */
const McpAuth = HttpRouter.middleware<{ provides: CurrentUser }>()(
  Effect.gen(function* () {
    const accounts = yield* Accounts
    const calls = yield* mcpLimiter
    const assistantOrigin = yield* makeAssistantOrigin
    return (httpEffect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const header = request.headers.authorization ?? ""
        const token = header.startsWith("Bearer ") ? header.slice(7).trim() : ""
        const origin = yield* assistantOrigin
        const access = token.startsWith(OAUTH_TOKEN_PREFIX)
          ? origin === undefined ? Option.none() : yield* accounts.connections.tokenUser(token, resourceOf(origin))
          : token ? Option.map(yield* accounts.accessTokenUser(token), (user) => ({ user, scopes: ALL_SCOPES })) : Option.none()
        const challenge = (error?: string) =>
          `Bearer realm="pocketpress"${error ? `, error="${error}"` : ""}${origin === undefined ? "" : `, resource_metadata="${resourceMetadataUrl(origin)}", scope="${SCOPE_TEXT}"`}`
        if (Option.isNone(access)) {
          return HttpServerResponse.jsonUnsafe(
            { error: "unauthorized", message: "Send a PocketPress access token: Authorization: Bearer ppat_… (If you did, the writer may have switched assistants off in PocketPress settings.)" },
            { status: 401, headers: { "www-authenticate": challenge(token ? "invalid_token" : undefined) } }
          )
        }
        const wait = calls.take(access.value.user.userId)
        if (wait > 0) {
          return HttpServerResponse.jsonUnsafe(
            { error: "rate_limited", message: `Too many calls for now. Wait ${wait} seconds and try again.`, retryAfterSeconds: wait },
            { status: 429, headers: { "retry-after": String(wait) } }
          )
        }
        if (!access.value.scopes.includes("suggest") && wantsToSuggest(yield* request.text.pipe(Effect.orElseSucceed(() => "")))) {
          return HttpServerResponse.jsonUnsafe({ error: "insufficient_scope", message: READ_ONLY }, { status: 403, headers: { "www-authenticate": challenge("insufficient_scope") } })
        }
        return yield* httpEffect.pipe(Effect.provideService(CurrentUser, access.value.user), Effect.provideService(Allowed, access.value.scopes))
      })
  })
)

export const MCP_PATH = "/mcp"

/** The MCP endpoint, as HTTP routes. Needs PostStore, FragmentStore, Accounts and a Mailer. */
export const McpRoutes = McpServer.layerHttp({
  name: "pocketpress",
  version: "0.1.0",
  instructions:
    "PocketPress is a writing app. You can read the writer's posts and inbox fragments, start drafts (for example from fragments), and suggest versions of blocks or alternative wordings for phrases. You can't change or delete what the writer wrote: suggestions sit next to their text until they pick one.",
  path: MCP_PATH,
  protocols: [McpProtocol.v2025_11_25, McpProtocol.v2025_06_18, McpProtocol.v2025_03_26],
  registrations: McpServer.toolkit(PocketPressTools).pipe(Layer.provide(ToolHandlers))
}).pipe(Layer.provide(McpAuth.layer))
