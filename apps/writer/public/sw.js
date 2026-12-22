// PocketPress service worker: lets the app start with no connection, so a fragment can be
// captured anywhere. It only caches the app itself (index.html and the fingerprinted files it
// loads). Drafts live in IndexedDB, and /api and /mcp are never touched here.
const CACHE = "pp-shell-v1"
const STATIC = ["/manifest.webmanifest", "/icon.svg"]
/** Give up on a slow network after this long and start from the cached app. */
const NAVIGATION_TIMEOUT_MS = 3000

const assetsIn = (html) => [...new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]))]

/** Does this look like the app's start page (not an error page that answered 200)? */
const looksLikeShell = (html) => html.includes('id="root"') && assetsIn(html).length > 0

/** Store this index.html and everything it loads; forget files older versions needed. */
const cacheShell = async (response) => {
  const cache = await caches.open(CACHE)
  const html = await response.clone().text()
  if (!looksLikeShell(html)) return
  const own = assetsIn(html)
  const assets = [...own]
  // Screens loaded on demand aren't in index.html; the build lists every file it made.
  try {
    const manifest = await (await fetch("/asset-manifest.json", { cache: "no-cache" })).json()
    for (const entry of Object.values(manifest)) {
      for (const f of [entry.file, ...(entry.css ?? [])]) if (typeof f === "string" && f.startsWith("assets/") && !assets.includes(`/${f}`)) assets.push(`/${f}`)
    }
  } catch { /* an older build without a manifest: they're cached when first used */ }
  for (const path of assets) {
    if (await cache.match(path)) continue
    const r = await fetch(path)
    if (r.ok && !(r.headers.get("content-type") ?? "").includes("text/html")) await cache.put(path, r)
    // The files the start page itself needs must all arrive, or this start page is a broken deploy:
    // keep the one we have (the page is not switched over below).
    else if (own.includes(path)) throw new Error(`missing ${path}`)
  }
  // Only once the new files are in, switch index.html over to them.
  await cache.put("/", response)
  // Keep this version's files and the previous one's: a page still open on the old version loads its screens later.
  const previous = await cache.match("/__assets.json").then((r) => (r ? r.json() : [])).catch(() => [])
  const keep = new Set([...assets, ...previous])
  for (const request of await cache.keys()) {
    const path = new URL(request.url).pathname
    if (path.startsWith("/assets/") && !keep.has(path)) await cache.delete(request)
  }
  await cache.put("/__assets.json", new Response(JSON.stringify(assets)))
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE)
    await cache.addAll(STATIC)
    const index = await fetch("/", { cache: "no-cache" })
    // A bad deploy (missing files, an error page): don't let the install fail forever; the app still starts from the network.
    if (index.ok) await cacheShell(index).catch(() => {})
    await self.skipWaiting()
  })())
})

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) if (name !== CACHE) await caches.delete(name)
    await self.clients.claim()
  })())
})

const isHtml = (r) => r.ok && (r.headers.get("content-type") ?? "").includes("text/html")

/** Network first, so a new version shows up on the next start; the cached app when offline or slow. */
const navigate = (event) => {
  const network = fetch(event.request)
  event.waitUntil(network.then((r) => (isHtml(r) ? cacheShell(r.clone()) : undefined)).catch(() => {}))
  const cached = () => caches.match("/").then((r) => r ?? Response.error())
  const timeout = new Promise((resolve) => setTimeout(resolve, NAVIGATION_TIMEOUT_MS)).then(cached)
  // A gateway error page (a deploy in progress) is no better than no connection: show the app.
  const usable = network.then((r) => (r.status >= 500 ? caches.match("/").then((c) => c ?? r) : r))
  return Promise.race([usable.catch(cached), timeout])
}

self.addEventListener("fetch", (event) => {
  const { request } = event
  if (request.method !== "GET") return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (url.pathname.startsWith("/api/") || url.pathname === "/mcp" || url.pathname.startsWith("/mcp/")) return
  // Public blog pages (/@handle/...) are the server's, not the app's: never answer them with the app.
  if (url.pathname.startsWith("/@")) return
  // Connecting an assistant: the consent page is the server's, and must never come from a cache.
  if (url.pathname.startsWith("/oauth/") || url.pathname.startsWith("/.well-known/")) return
  // The legal pages and the report form are the server's too.
  if (url.pathname === "/terms" || url.pathname === "/privacy" || url.pathname === "/report") return
  // As are the pages a blog's subscription emails open.
  if (url.pathname.startsWith("/subscribe/") || url.pathname === "/unsubscribe") return

  if (request.mode === "navigate") {
    event.respondWith(navigate(event))
    return
  }
  if (url.pathname.startsWith("/assets/")) {
    // Fingerprinted: a cached copy is always right.
    event.respondWith(
      caches.match(request).then((hit) =>
        hit ?? fetch(request).then(async (r) => {
          // An error page that answered 200 in place of a missing file must never be kept as that file.
          if (r.ok && !(r.headers.get("content-type") ?? "").includes("text/html")) await (await caches.open(CACHE)).put(request, r.clone())
          return r
        })
      )
    )
    return
  }
  if (STATIC.includes(url.pathname)) {
    event.respondWith(fetch(request).catch(() => caches.match(request).then((r) => r ?? Response.error())))
  }
})
