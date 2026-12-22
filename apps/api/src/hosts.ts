import type { HttpServerRequest } from "effect/http"
import { BlockList, isIPv4, isIPv6 } from "node:net"

/**
 * The name in a Host value, spelled one way: lowercase, no port, no trailing dot, IPv6 in brackets and
 * shortened. Undefined when there is none. Something that isn't a host comes back as it was, so it
 * matches nothing.
 */
export const hostName = (raw: string | undefined): string | undefined => {
  const value = raw?.split(",")[0]!.trim().toLowerCase()
  if (!value) return undefined
  if (/[/\\?#@\s]/.test(value)) return value
  const name = URL.parse(`http://${isIPv6(value) ? `[${value}]` : value}`)?.hostname
  return name ? name.replace(/\.$/, "") : value
}

/**
 * The host a request was made to. A proxy that rewrites Host says what it was in X-Forwarded-Host. Anyone
 * can write either header, so this may choose what to show, never who someone is or where a link points.
 */
export const requestHost = (request: Pick<HttpServerRequest.HttpServerRequest, "headers" | "originalUrl">): string | undefined =>
  hostName(request.headers["x-forwarded-host"]) ?? hostName(request.headers["host"]) ?? hostName(URL.parse(request.originalUrl)?.host)

const privateAddresses = new BlockList()
for (const [net, bits] of [["127.0.0.0", 8], ["10.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16], ["169.254.0.0", 16], ["100.64.0.0", 10]] as const) {
  privateAddresses.addSubnet(net, bits, "ipv4")
}
privateAddresses.addAddress("0.0.0.0", "ipv4")
privateAddresses.addSubnet("::", 127, "ipv6") // :: and ::1
privateAddresses.addSubnet("fc00::", 7, "ipv6")
privateAddresses.addSubnet("fe80::", 10, "ipv6")

/**
 * True for names only this machine or its own network can use: loopback and private addresses, names without a
 * dot (`localhost`, a container's name) and the endings set aside for private use. Nobody can point a public
 * domain at us under one of these. `name` comes from `hostName`.
 */
export const isInternalHost = (name: string): boolean => {
  if (name.startsWith("[")) {
    const ip = name.slice(1, -1)
    return isIPv6(ip) && privateAddresses.check(ip, "ipv6")
  }
  if (/^[\d.]+$/.test(name)) return isIPv4(name) && privateAddresses.check(name, "ipv4")
  return /^[a-z0-9_-]+$/.test(name) || /\.(localhost|local|internal|home\.arpa)$/.test(name)
}
