# Connecting an assistant (MCP)

PocketPress runs an [MCP](https://modelcontextprotocol.io) server at `/mcp` on the same address as the app, so assistants such as Claude can work with your posts.

## What an assistant can do

| Tool | What it does |
| --- | --- |
| `list_posts` | Lists your posts, most recently edited first, a page at a time (`limit`, `offset`). `query` finds words in the title, opening words or tags. |
| `list_fragments` | Lists the notes in your inbox, oldest first, a page at a time (used ones too with `includeUsed`; `query` searches the text). Ask an assistant to shape some into a draft and it reads them here, then calls `create_draft`. |
| `read_post` | Reads a post: title, tags, blocks, every version of each block and which one you chose. |
| `create_draft` | Starts a new draft post from paragraphs, headings, quotes and lists. Its blocks are marked as written by AI. |
| `add_version` | Adds a version of one block next to yours, marked AI. Yours stays chosen; swipe to compare. |
| `add_alternatives` | Offers other wordings for a phrase in a block. The phrase stays as written; tap it to pick one. |

An assistant can't edit or delete what you wrote (posts or inbox fragments), change which version is chosen, publish, or remove versions. A block holds at most 5 versions; when it's full, `add_version` says so and adds nothing.

If you edit a block while an assistant is adding to it, the assistant's change is applied again on top of your new text, or refused if you keep typing. If your phone was offline and sends an older edit of that block later, both texts are kept and the block asks you to pick.

## Connect

1. In the app: posts list → **Assistants** → **Create access token**. Copy the token; it's shown once.
2. Point your MCP client at `https://<your server>/mcp` with the header `Authorization: Bearer <token>`.

Claude Code:

```sh
claude mcp add --transport http pocketpress https://<your server>/mcp --header "Authorization: Bearer ppat_…"
```

Tokens start with `ppat_`. Revoke one on the same screen; assistants using it stop working at once. Each account can have up to 20.

## Notes

- Transport: Streamable HTTP, protocol versions 2025-11-25, 2025-06-18 and 2025-03-26. Requests that carry a browser `Origin` header are refused, so web pages can't call it with someone's token.
- The server stores only a hash of each token.
- In test mode (no database) tokens live in memory like everything else: a restart wipes them, and you create a new one.
- A phone with the post open picks up an assistant's suggestions within about 15 seconds, or as soon as it comes back to the foreground, without moving the cursor.
