/** A small MCP client over Streamable HTTP, enough to act as an assistant in tests. */
export const connectMcp = async (baseUrl: string, token: string) => {
  const url = `${baseUrl}/mcp`
  const base = { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` }
  const init = await fetch(url, {
    method: "POST", headers: base,
    body: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "1" } } })
  })
  if (init.status !== 200) return { status: init.status, tool: null }
  const headers = { ...base, "mcp-session-id": init.headers.get("mcp-session-id")!, "mcp-protocol-version": "2025-06-18" }
  await fetch(url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) })
  let id = 1
  const tool = async (name: string, args: Record<string, unknown> = {}) => {
    const res = await fetch(url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name, arguments: args } }) })
    const body = (await res.json()) as { result: { isError: boolean; content: Array<{ text: string }> } }
    const text = body.result.content[0]!.text
    return { isError: body.result.isError, text, data: body.result.isError ? undefined : JSON.parse(text) }
  }
  return { status: 200, tool }
}
