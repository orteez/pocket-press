// Loaded into a test server with NODE_OPTIONS=--import. It stands in for the internet: the name
// assistant.test gets a public address, and https requests to it are answered here with the app's
// description. The server's own code (address checks included) runs unchanged, and nothing leaves the machine.
import dns from "node:dns/promises"
import http from "node:http"
import https from "node:https"
import { syncBuiltinESMExports } from "node:module"

const HOST = "assistant.test"
const { resolve4, resolve6 } = dns.Resolver.prototype
dns.Resolver.prototype.resolve4 = function (host) { return host === HOST ? Promise.resolve(["93.184.215.14"]) : resolve4.call(this, host) }
dns.Resolver.prototype.resolve6 = function (host) { return host === HOST ? Promise.resolve([]) : resolve6.call(this, host) }

const site = http.createServer((req, res) => {
  res.setHeader("content-type", "application/json")
  res.end(JSON.stringify({
    client_id: `https://${HOST}${req.url}`, client_name: "Helper", redirect_uris: ["http://127.0.0.1/callback"], grant_types: ["authorization_code", "refresh_token"]
  }))
}).listen(0, "127.0.0.1")
site.unref()

const real = https.request
https.request = (options, onResponse) => {
  if (options?.hostname !== HOST) return real(options, onResponse)
  const { lookup: _, ...rest } = options
  return http.request({ ...rest, protocol: "http:", hostname: "127.0.0.1", port: site.address().port }, onResponse)
}
syncBuiltinESMExports()
