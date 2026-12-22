# 0009: OAuth for assistants

- **Status:** Accepted, 2026-12-22 (OAuth for assistants in [`../decisions.md`](../decisions.md), which wins where the two differ). Steps 1 and 2 are built. Step 3 isn't: no real assistant has been tried.
- **Builds on:** MCP for assistants in [`../decisions.md`](../decisions.md), [`../mcp.md`](../mcp.md).

## Questions for the owner

None. It changes how an assistant connects, not what it may do.

## What's there now

Assistants send a token the writer copied from the app (`ppat_…`). That works in tools with a config file, and not in apps that only offer "Connect" and a web page, nor comfortably on a phone. The server speaks MCP versions up to 2025-11-25.

## Proposal

Our server becomes both the thing being accessed and the one that grants access. The current specification (2026-07-28, read 2026-12-22) asks for:

| Piece | What we'd do |
|---|---|
| Finding us | `/.well-known/oauth-protected-resource` (required), and `/.well-known/oauth-authorization-server` |
| The `401` | Add `resource_metadata` and `scope` to `WWW-Authenticate` |
| Who the app is | Client ID Metadata Documents: the app's id is a web address we fetch. Dynamic registration is deprecated, so leave it out unless an assistant people use needs it |
| Codes | PKCE always, exact redirect addresses, single use, one minute. Send `iss` with the code |
| Tokens | Valid only for our `/mcp` address, stored hashed, one hour, with refresh tokens replaced on each use |

- **Two permissions:** `read`, and `suggest` (add versions and drafts). The writer can grant only `read`. No permission to edit or publish exists.
- **The consent page** shows the app's name *and its web address*, since anyone can call themselves Claude, and says in our own words what it can and can't do.
- **The Assistants screen** lists connections beside tokens, with last use and Disconnect.
- **Personal tokens stay.**
- **Everything that applies to tokens applies here:** AI off turns it off, the same rate limit, erased with the account, not available in god mode.

## Considered and not proposed

- **An outside identity service:** more moving parts, and another company in the sign-in path.
- **Long-lived tokens without refresh:** simpler, but a leaked one works until someone notices.

## Traps

- **Fetching the app's metadata means our server opens an address a stranger chose.** HTTPS only, no private or local addresses (checked after DNS), no redirects, small, a short timeout, and cached.
- **The consent page must not be framed or auto-submitted**, and a session cookie alone isn't consent.
- **Reusing a refresh token means it leaked:** end that connection.
- **MCP sessions are in memory.** See [0010](0010-more-than-one-server.md).
- **Check that `effect/ai` supports the newer protocol version** before promising it. OAuth works with the older ones.

## Steps

1. Metadata documents and the `401` header.
2. Store (both backends), consent page, code and token endpoints, abuse tests.
3. Try it with the assistants people use, and list the ones that worked in `mcp.md`.
